'use strict';
// Release-gate Story: spec check (design: release-gate-story-spec-lane).
//
// The tracker lane's one /execute-test run on a spec that carries `Story:` — the
// only place the gate exercises the four effects of the test-execution tracker
// hooks (Gate S / Gate E). The runner approves both gates as the consumer; this
// script does the part a model must not judge, because a confident wrong PASS is
// the one unacceptable outcome: it re-reads the board and checks the effects.
//
//   prepare --project <dir> --pool <file> --story <id> --case <id>
//     Validates the pool (binding, suite, workflow, --case is a pool id), refuses to
//     overwrite a different non-empty config value, reads the board (GET only) for the
//     preconditions, then writes AZURE_TEST_PLAN_ID (.env) and azure.workflow
//     (config/project.json) into the throwaway project, the spec (from
//     fixtures/story-spec.md) and the pre-run snapshot. Nothing is written on a refusal.
//     -> {ok, spec, planId, snapshot}
//   verify  --project <dir> --ledger <ledger.json> --summary <run-summary.json>
//     Ledgers the suite and run the plugin's flow created (discovered, idempotent,
//     BEFORE the verdict), then re-reads the four effects (GET only):
//       storyMoved  the story is in azure.workflow.inTestState
//       taskClosed  the Test Execution task is in taskClosedState and its CompletedWork =
//                   snapshot + tracker_proposal.js hours (±0.005)
//       suite       a requirement suite for the story exists in the plan
//       outcome     the case's point outcome = the proposal's outcome for the case
//     -> {ok, effects:{storyMoved, taskClosed, suite, outcome}, recorded, line}
//   plan    --project <dir>
//     Sentinel: sends nothing, prints the PLAN line.
//
// No Test Case is minted: --case is a pool id that /design-test already relinked
// Tested By to the fixture story. The snapshot lives beside the ledger.
//
// Output: one JSON line, never a URL, an org/project name or a secret.
// Exit: 0 ok · 1 precondition (prepare) / missing effects (verify) · 2 usage, binding or
// config, or (verify) a tracker outage — `reason: "tracker"`, the runner retries once.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const gl = require('./gate-ledger.js');
const { loadNeedles } = require('./scan-secrets.js');
const pc = require(path.join(__dirname, '..', 'lib', 'project_config.js'));
const { createAdapter } = require(path.join(__dirname, '..', 'lib', 'tracker', 'adapters', 'ado.js'));
const { TrackerError } = require(path.join(__dirname, '..', 'lib', 'tracker', 'errors.js'));
const { propose } = require(path.join(__dirname, '..', '..', 'skills', 'test-execution', 'scripts', 'tracker_proposal.js'));

const SPEC_REL = 'test/release-gate/story-spec.md';
const SNAPSHOT_REL = '.agentex/release-gate/story-spec-snapshot.json';
const TEMPLATE = path.join(__dirname, 'fixtures', 'story-spec.md');
const TESTED_BY = 'Microsoft.VSTS.Common.TestedBy-Forward';
const COMPLETED_WORK = 'Microsoft.VSTS.Scheduling.CompletedWork';
const HOURS_TOLERANCE = 0.005;
const WORKFLOW_KEYS = ['devDoneStates', 'inTestState', 'qaStates', 'terminalStates', 'taskActiveState', 'taskClosedState', 'testCaseReadyState'];
const EFFECTS = ['storyMoved', 'taskClosed', 'suite', 'outcome'];

function fail(message, exitCode = 2, extra = {}) {
  const e = new Error(message);
  e.exitCode = exitCode;
  Object.assign(e, extra);
  return e;
}
const isId = (v) => /^[1-9][0-9]*$/.test(String(v)) && Number.isSafeInteger(Number(v));
const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const posix = (p) => p.split('/').join(path.sep);

// An error text safe to print: op / status / serverMessage only, env values redacted, URLs gone.
function safeText(e, project) {
  let text = e && e.op ? `${e.op}${e.status ? ` HTTP ${e.status}` : ' failed'}${e.serverMessage ? ` — ${e.serverMessage}` : ''}` : String((e && e.message) || e);
  let needles = [];
  try { needles = loadNeedles(path.resolve(project)); } catch { /* nothing to redact */ }
  return gl.redactReason(text, needles.map(([, x]) => x));
}

function readJson(file, what) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw fail(`cannot read ${what}: ${gl.scrubUrls(e.message)}`); }
}

// sha256(AZURE_URL|AZURE_PROJECT) first 12 hex chars — the pool's bindingRule, from the project's env.
function bindingOf(project) {
  const url = pc.readEnvVar(project, 'AZURE_URL');
  const proj = pc.readEnvVar(project, 'AZURE_PROJECT');
  if (!url || !proj) throw fail('cannot compute the pool binding: AZURE_URL / AZURE_PROJECT are not set in the throwaway project (inject-env first)');
  return crypto.createHash('sha256').update(`${url}|${proj}`).digest('hex').slice(0, 12);
}

const outcomeOf = (point) => (point && point.results && point.results.outcome ? String(point.results.outcome) : null);
const runIdOf = (point) => {
  const r = point && point.results;
  const id = r && (r.lastTestRunId !== undefined ? r.lastTestRunId : (r.lastTestRun && r.lastTestRun.id));
  return id === undefined || id === null || id === '' ? null : Number(id);
};

// Mirrors testplan.js findPoint: the first suite of the plan that holds a point for the case.
async function findPoint(adapter, planId, caseId, suites) {
  for (const s of suites) {
    const pt = await adapter.getPoint(planId, s.id, caseId);
    if (pt) return { suiteId: Number(s.id), pointId: pt.id === undefined ? null : Number(pt.id), outcome: outcomeOf(pt), runId: runIdOf(pt) };
  }
  return null;
}
const requirementSuites = (suites, story) => suites.filter((s) => s.suiteType === 'requirementTestSuite' && String(s.requirementId) === String(story));

function adapterFor(project, adapter, fetch) {
  if (adapter) return adapter;
  try { return createAdapter({ cwd: project, ...(fetch ? { fetch } : {}) }); } catch (e) { throw fail(safeText(e, project)); }
}

// ── prepare ─────────────────────────────────────────────────────────────────
async function prepare({ project, poolFile, story, caseId, adapter, fetch } = {}) {
  try {
    if (!project || !poolFile || story === undefined || caseId === undefined) throw fail('usage: story-spec-check.js prepare --project <dir> --pool <file> --story <id> --case <id>');
    if (!isId(story)) throw fail(`--story needs a positive canonical numeric id (got ${JSON.stringify(String(story))})`);
    if (!isId(caseId)) throw fail(`--case needs a positive canonical numeric id (got ${JSON.stringify(String(caseId))})`);
    project = path.resolve(project);
    const pool = readJson(poolFile, 'the pool file');
    if (!pool.projectBinding) throw fail('the pool file carries no projectBinding — treated as absent (fail closed)');
    if (pool.projectBinding !== bindingOf(project)) throw fail('the pool is not bound to this tracker project (projectBinding mismatch) — treated as absent; none of its ids is touched');
    const suite = pool.suite;
    if (!suite || !isId(suite.planId) || !isId(suite.suiteId)) throw fail('the pool file has no bound suite (suite.planId / suite.suiteId) — bootstrap it first');
    if (!Array.isArray(pool.testCaseIds) || !pool.testCaseIds.map(Number).includes(Number(caseId))) throw fail(`--case ${caseId} is not in the pool's testCaseIds — no Test Case is minted for this step`);
    const wf = pool.workflow;
    if (!wf || typeof wf !== 'object') throw fail('the pool file has no workflow block (the private project\'s state names, filled by the maintainer once)');
    const noKeys = WORKFLOW_KEYS.filter((k) => empty(wf[k]));
    if (noKeys.length) throw fail(`the pool workflow block is missing: ${noKeys.join(', ')}`);

    const planId = Number(suite.planId);
    // Conflicts first (exit 2, nothing written): never overwrite a different non-empty value.
    const cfgFile = path.join(project, 'config', 'project.json');
    if (!fs.existsSync(cfgFile)) throw fail('config/project.json is missing in the throwaway project — run the wizard first');
    const cfg = readJson(cfgFile, 'config/project.json');
    cfg.azure = cfg.azure && typeof cfg.azure === 'object' ? cfg.azure : {};
    if (!empty(cfg.azure.testPlanId) && String(cfg.azure.testPlanId) !== String(planId)) throw fail('azure.testPlanId is already set to a different plan — refusing to overwrite it');
    const envFile = path.join(project, '.env');
    let envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
    const envRe = /^([ \t]*(?:export[ \t]+)?AZURE_TEST_PLAN_ID[ \t]*=)(.*)$/m;
    const envMatch = envText.match(envRe);
    const envValue = envMatch ? envMatch[2].trim() : '';
    if (envValue !== '' && envValue !== String(planId)) throw fail('AZURE_TEST_PLAN_ID is already set to a different plan in the throwaway .env — refusing to overwrite it');
    const workflow = cfg.azure.workflow && typeof cfg.azure.workflow === 'object' ? cfg.azure.workflow : {};
    for (const k of Object.keys(wf)) {
      if (!empty(workflow[k]) && !same(workflow[k], wf[k])) throw fail(`azure.workflow.${k} is already set to a different value — refusing to overwrite it`);
    }

    // Preconditions: reads only, nothing written yet.
    const a = adapterFor(project, adapter, fetch);
    const s = await a.getStory(story);
    const state = s.state;
    if (!(Array.isArray(wf.devDoneStates) ? wf.devDoneStates : [wf.devDoneStates]).includes(state)) {
      throw fail(`story ${story} is in state "${state}", which is not in devDoneStates — the Gate S move to the in-test state would be skipped`, 1);
    }
    const children = await a.listChildren(s);
    const candidates = children.filter((c) => String(c.title).replace(/^\s*\[testing\]/i, '').trim().toLowerCase() === 'test execution');
    if (candidates.length === 0) throw fail(`story ${story} has no "[Testing] Test Execution" task among its children (run /estimate-story first)`, 1);
    if (candidates.length > 1) throw fail(`story ${story} has ${candidates.length} "[Testing] Test Execution" tasks — the check never picks one`, 1);
    const testedBy = ((s.raw && s.raw.relations) || []).filter((r) => r.rel === TESTED_BY)
      .map((r) => (String(r.url || '').match(/\/(\d+)$/) || [])[1]).filter(Boolean).map(Number);
    if (!testedBy.includes(Number(caseId))) throw fail(`case ${caseId} is not tested-by story ${story} (run /design-test so the pool case is relinked Tested By first)`, 1);
    const task = await a.getWorkItem(candidates[0].id);
    const tf = (task && task.fields) || {};
    const kase = await a.getWorkItem(caseId);
    const suites = await a.listSuites(planId);
    const point = await findPoint(a, planId, caseId, suites);
    const snapshot = {
      schemaVersion: 1,
      story: { id: Number(story), state },
      task: { id: Number(candidates[0].id), state: tf['System.State'] || candidates[0].state || null, completedWork: Number(tf[COMPLETED_WORK] || 0) },
      caseId: Number(caseId),
      caseState: (kase && kase.fields && kase.fields['System.State']) || null,
      planId,
      suiteId: Number(suite.suiteId),
      suiteIdsBefore: requirementSuites(suites, story).map((x) => Number(x.id)),
      point,
      spec: SPEC_REL,
    };

    // Writes.
    cfg.azure.workflow = { ...workflow, ...wf };
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
    if (envValue === '') {
      envText = envMatch ? envText.replace(envRe, `$1${planId}`) : `${envText}${envText && !envText.endsWith('\n') ? '\n' : ''}AZURE_TEST_PLAN_ID=${planId}\n`;
      fs.writeFileSync(envFile, envText);
    }
    const specFile = path.join(project, posix(SPEC_REL));
    fs.mkdirSync(path.dirname(specFile), { recursive: true });
    fs.writeFileSync(specFile, fs.readFileSync(TEMPLATE, 'utf8').replaceAll('{{STORY}}', String(story)).replaceAll('{{CASE}}', String(caseId)));
    const snapFile = path.join(project, posix(SNAPSHOT_REL));
    fs.mkdirSync(path.dirname(snapFile), { recursive: true });
    fs.writeFileSync(snapFile, JSON.stringify(snapshot, null, 2) + '\n');
    return { ok: true, exitCode: 0, spec: SPEC_REL, planId, snapshot };
  } catch (e) {
    return failure(e, project);
  }
}

// ── verify ──────────────────────────────────────────────────────────────────
async function verify({ project, ledgerFile, summaryFile, adapter, fetch } = {}) {
  try {
    if (!project || !ledgerFile || !summaryFile) throw fail('usage: story-spec-check.js verify --project <dir> --ledger <ledger.json> --summary <run-summary.json>');
    project = path.resolve(project);
    const ledger = readJson(ledgerFile, 'the ledger');
    if (ledger.mode !== 'live') throw fail('verify reads the real board — it needs a live ledger (use `plan` for a sentinel run)');
    const snapFile = path.join(project, posix(SNAPSHOT_REL));
    if (!fs.existsSync(snapFile)) throw fail('no story-spec snapshot in the throwaway project — `prepare` did not run or did not finish');
    const snap = readJson(snapFile, 'the story-spec snapshot');
    const summaryPath = path.resolve(summaryFile);
    if (!fs.existsSync(summaryPath)) throw fail('the run summary does not exist — the run did not finish');
    const cfg = pc.loadProjectConfig(project);
    const wf = (cfg.azure && cfg.azure.workflow) || {};
    for (const k of ['inTestState', 'taskClosedState']) if (empty(wf[k])) throw fail(`azure.workflow.${k} is not set in the throwaway project`);

    // The expected outcome and hours come from the plugin's own proposal script, never from here.
    let expected = null; let proposalNote = null;
    try {
      const prop = propose(summaryPath, project);
      const st = prop.stories.find((x) => String(x.story) === String(snap.story.id));
      if (!st) proposalNote = 'the run summary has no scenario linked to the story';
      else expected = { hours: st.hours, outcome: (st.records.find((r) => String(r.caseId) === String(snap.caseId)) || {}).outcome || null };
      if (expected && !expected.outcome) proposalNote = 'the run settled no outcome for the case';
    } catch (e) { proposalNote = `the tracker proposal was refused: ${safeText(e, project)}`; }

    const a = adapterFor(project, adapter, fetch);
    const planId = Number(snap.planId);
    const record = (entry) => {
      const have = gl.readLedger(ledgerFile).entries.some((x) => x.kind === 'created' && x.type === entry.type && Number(x.id) === Number(entry.id));
      if (!have) gl.recordEntry(ledgerFile, { kind: 'created', ...entry });
    };

    // suite + outcome first: what the flow created is ledgered before anything can fail.
    const suites = await a.listSuites(planId);
    const reqSuite = requirementSuites(suites, snap.story.id)[0] || null;
    const suiteCreated = Boolean(reqSuite) && !(snap.suiteIdsBefore || []).includes(Number(reqSuite.id));
    if (suiteCreated) {
      record({ step: 'story-spec-suite', describe: `requirement suite for story ${snap.story.id} created by the Gate S flow`, type: 'Test Suite', id: reqSuite.id, planId });
    }
    const point = await findPoint(a, planId, snap.caseId, suites);
    const before = snap.point || {};
    const runCreated = Boolean(point) && point.runId !== null && point.runId !== before.runId;
    if (runCreated) record({ step: 'story-spec-run', describe: `test run recorded for case ${snap.caseId} by the Gate E flow`, type: 'Test Run', id: point.runId });
    const warnings = [];
    if (point && point.outcome && point.outcome !== before.outcome && point.runId === null) {
      warnings.push('the point changed but no run id could be read from it — the created run could not be ledgered');
    }

    const story = await a.getWorkItem(snap.story.id);
    const task = await a.getWorkItem(snap.task.id);
    const tf = (task && task.fields) || {};
    const effects = {
      storyMoved: Boolean(story && story.fields) && story.fields['System.State'] === wf.inTestState,
      taskClosed: Boolean(expected) && tf['System.State'] === wf.taskClosedState
        && Math.abs(Number(tf[COMPLETED_WORK] || 0) - (Number(snap.task.completedWork) + expected.hours)) <= HOURS_TOLERANCE + 1e-9,
      suite: Boolean(reqSuite),
      // Ambiguous case: the point already carried the expected outcome before the run, so a stale
      // value could satisfy the check with the Gate E write failed — then a NEW run id is required.
      outcome: Boolean(expected && expected.outcome && point && point.outcome && point.outcome.toLowerCase() === expected.outcome.toLowerCase())
        && !(before.outcome && before.outcome.toLowerCase() === expected.outcome.toLowerCase() && !runCreated),
    };
    const recorded = {
      suite: reqSuite ? { id: Number(reqSuite.id), created: suiteCreated } : null,
      run: point && point.runId !== null ? { id: point.runId, created: runCreated } : null,
    };
    const missingEffects = EFFECTS.filter((k) => !effects[k]);
    const ok = missingEffects.length === 0;
    return {
      ok, exitCode: ok ? 0 : 1, effects, recorded,
      line: ok
        ? `story-spec: PASS — story moved, Test Execution closed (+${expected.hours} h), suite ${suiteCreated ? 'created' : 'found'}, outcome ${expected.outcome} recorded`
        : `story-spec: FAIL — missing: ${missingEffects.join(', ')}`,
      ...(proposalNote ? { note: proposalNote } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  } catch (e) {
    return failure(e, project);
  }
}

// ── plan (sentinel) ─────────────────────────────────────────────────────────
function plan() {
  return {
    ok: true, exitCode: 0, mode: 'plan',
    steps: [
      'prepare — would validate the pool binding, write AZURE_TEST_PLAN_ID + azure.workflow, the spec and the snapshot (GET reads only)',
      '/execute-test on the spec — Gate S and Gate E approved as shown; sentinel mode stops at the descriptors',
      'verify — would re-read the story, the Test Execution task, the requirement suite and the case point (GET only)',
    ],
    line: 'story-spec: PLAN — sentinel, nothing sent',
  };
}

function failure(e, project) {
  if (e instanceof TrackerError || (e && e.op && e.exitCode === undefined)) {
    return { ok: false, exitCode: 2, reason: 'tracker', error: safeText(e, project || '.') };
  }
  if (e && e.exitCode) {
    return { ok: false, exitCode: e.exitCode, error: gl.scrubUrls(e.message), ...(e.exitCode === 2 ? { reason: 'config' } : {}) };
  }
  throw e;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
if (require.main === module) {
  (async () => {
    try {
      const [cmd, ...rest] = process.argv.slice(2);
      const flags = {};
      for (let i = 0; i < rest.length; i += 2) {
        if (!rest[i].startsWith('--') || rest[i + 1] === undefined) throw fail(`bad flag pair near ${rest[i]}`);
        flags[rest[i].slice(2)] = rest[i + 1];
      }
      if (!['prepare', 'verify', 'plan'].includes(cmd)) throw fail('usage: story-spec-check.js <prepare|verify|plan> --project <dir> [flags]');
      if (!flags.project) throw fail('--project <throwaway project dir> is required');
      const result = cmd === 'plan' ? plan()
        : cmd === 'prepare' ? await prepare({ project: flags.project, poolFile: flags.pool, story: flags.story, caseId: flags.case })
          : await verify({ project: flags.project, ledgerFile: flags.ledger, summaryFile: flags.summary });
      console.log(JSON.stringify(result));
      process.exitCode = result.exitCode;
    } catch (e) {
      console.log(JSON.stringify({ ok: false, error: gl.scrubUrls(e.message) }));
      process.exitCode = e.exitCode || 1;
    }
  })();
}

module.exports = { prepare, verify, plan };
