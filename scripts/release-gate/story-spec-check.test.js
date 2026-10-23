'use strict';
// Unit tests for the release gate's Story: spec check (prepare / verify / plan).
// Run: node scripts/release-gate/story-spec-check.test.js — fully offline: the
// tracker adapter runs over a scripted fake fetch (an in-memory board that records
// every request); the CLI cases run `plan` and exit-2 paths, which send nothing.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const gl = require('./gate-ledger.js');
const { prepare, verify, plan } = require('./story-spec-check.js');
const { createAdapter } = require('../lib/tracker/adapters/ado.js');
const { parseTrackerHeaders } = require('../../skills/test-execution/scripts/spec_drivers.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}
for (const k of Object.keys(process.env)) if (k.startsWith('AZURE_') || k === 'AGENTEX_CI') delete process.env[k];

const CLI = path.join(__dirname, 'story-spec-check.js');
const PAT = 'EVAL_SENTINEL_PAT_storyspec1';
const ORG_URL = 'https://dev.azure.com/exampleorg';
const PROJECT = 'Sample Project';
const BINDING = crypto.createHash('sha256').update(`${ORG_URL}|${PROJECT}`).digest('hex').slice(0, 12);
const WORKFLOW = {
  devDoneStates: ['Ready for QA'], inTestState: 'In Test', qaStates: ['In Test', 'QA Done'], terminalStates: ['Done'],
  taskActiveState: 'Active', taskClosedState: 'Closed', testCaseReadyState: 'Ready',
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-ss-'));

// A throwaway consumer project: .env with the injected tracker keys, a wizard-style config.
function project({ env = '', config = { azure: {} } } = {}) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), `AZURE_PAT=${PAT}\nAZURE_URL=${ORG_URL}\nAZURE_PROJECT=${PROJECT}\nAZURE_TEST_PLAN_ID=\n${env}`);
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify(config, null, 2));
  return dir;
}
function poolFile(over = {}) {
  const f = path.join(tmp(), 'pool.json');
  fs.writeFileSync(f, JSON.stringify({
    projectBinding: BINDING, testCaseIds: [501, 502], suite: { planId: 30, suiteId: 31 }, workflow: WORKFLOW, ...over,
  }));
  return f;
}
const snapshotOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.agentex', 'release-gate', 'story-spec-snapshot.json'), 'utf8'));
const treeOf = (dir) => {
  const out = {};
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
};

// An in-memory board behind a fake fetch. Records every request.
function board(over = {}) {
  const w = {
    story: { id: 7, state: 'Ready for QA' },
    tasks: [{ id: 8, title: '[Testing] Test Execution', state: 'New', completed: 1.5 }, { id: 9, title: '[Testing] Test Creation', state: 'Closed', completed: 2 }],
    caseId: 501, caseState: 'Design', testedBy: [501],
    suites: [{ id: 31, name: 'Pool suite', suiteType: 'staticTestSuite' }],
    points: { 31: { id: 900, results: { outcome: 'unspecified' } } },
    down: false, calls: [], ...over,
  };
  const json = (body, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), headers: { get: () => null } });
  const wi = (id) => {
    const t = w.tasks.find((x) => x.id === id);
    if (t) return { id, fields: { 'System.WorkItemType': 'Task', 'System.Title': t.title, 'System.State': t.state, 'Microsoft.VSTS.Scheduling.CompletedWork': t.completed } };
    if (id === w.story.id) {
      return {
        id, fields: { 'System.WorkItemType': 'User Story', 'System.State': w.story.state, 'System.Title': 'Story' },
        relations: [
          ...w.tasks.map((x) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `${ORG_URL}/_apis/wit/workItems/${x.id}` })),
          ...w.testedBy.map((c) => ({ rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: `${ORG_URL}/_apis/wit/workItems/${c}` })),
        ],
      };
    }
    if (id === w.caseId) return { id, fields: { 'System.WorkItemType': 'Test Case', 'System.State': w.caseState } };
    return null;
  };
  w.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    w.calls.push({ method, url: String(url) });
    if (w.down) throw new TypeError(`fetch failed (${url})`);
    let m = String(url).match(/\/wit\/workitems\/(\d+)\?/);
    if (m && method === 'GET') { const b = wi(Number(m[1])); return b ? json(b) : json({ message: 'not found' }, 404); }
    m = String(url).match(/\/testplan\/Plans\/(\d+)\/suites\?/i);
    if (m && method === 'GET') return json({ value: w.suites });
    m = String(url).match(/\/testplan\/Plans\/(\d+)\/Suites\/(\d+)\/TestPoint\?/i);
    if (m && method === 'GET') { const p = w.points[Number(m[2])]; return json({ value: p ? [p] : [] }); }
    return json({}, 404);
  };
  // What the plugin's flow leaves behind after a good run: story moved, task closed with the hours,
  // a requirement suite, one outcome recorded on the case's point.
  w.finish = ({ hours = 1.25, outcome = 'passed' } = {}) => {
    w.story.state = 'In Test';
    const t = w.tasks[0]; t.state = 'Closed'; t.completed = t.completed + hours;
    if (!w.suites.some((s) => s.requirementId === w.story.id)) w.suites.push({ id: 41, name: 'Story', suiteType: 'requirementTestSuite', requirementId: w.story.id });
    w.points[31] = { id: 900, results: { outcome, lastTestRunId: 700 } };
  };
  w.adapter = (dir) => createAdapter({ cwd: dir, fetch: w.fetch });
  return w;
}
const onlyGets = (w) => w.calls.every((c) => c.method === 'GET');

// A prepared project with its ledger and a run summary of one scenario lasting 1.25 h.
async function prepared(w, { status = 'passed', ms = 4500000 } = {}) {
  const dir = project();
  const r = await prepare({ project: dir, poolFile: poolFile(), story: 7, caseId: 501, adapter: w.adapter(dir) });
  assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
  const ledgerFile = path.join(dir, '.agentex', 'release-gate', 'ledger.json');
  gl.openLedger(ledgerFile, 'live');
  const runDir = path.join(dir, 'executions', 'execu_1');
  fs.mkdirSync(runDir, { recursive: true });
  const summary = path.join(runDir, 'run-summary.json');
  fs.writeFileSync(summary, JSON.stringify({
    schemaVersion: 2, title: 't', date: 'd',
    run: { durationMs: ms, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T02:00:00Z', mode: 'sequential' }, summary: {},
    testCases: [{ name: 'Home page loads', spec: r.spec, status, durationMs: ms, caseIds: [501], steps: [] }],
  }));
  return { dir, ledgerFile, summary, snapshot: r.snapshot };
}
const verifyIn = (w, p) => verify({ project: p.dir, ledgerFile: p.ledgerFile, summaryFile: p.summary, adapter: w.adapter(p.dir) });

(async () => {
  // ════ prepare (AC6) ════
  await test('AC6 prepare: writes AZURE_TEST_PLAN_ID + azure.workflow, the spec from the template and the snapshot; GET only', async () => {
    const w = board();
    const dir = project({ config: { azure: { assignee: 'someone' }, other: 1 } });
    const r = await prepare({ project: dir, poolFile: poolFile(), story: '7', caseId: '501', adapter: w.adapter(dir) });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.planId, 30);
    assert.ok(onlyGets(w) && w.calls.length > 0);
    const env = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    assert.match(env, /^AZURE_TEST_PLAN_ID=30$/m);
    assert.strictEqual((env.match(/AZURE_TEST_PLAN_ID/g) || []).length, 1, 'filled in place, not appended');
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config', 'project.json'), 'utf8'));
    assert.deepStrictEqual(cfg.azure.workflow, WORKFLOW);
    assert.strictEqual(cfg.azure.assignee, 'someone');
    assert.strictEqual(cfg.other, 1);
    const spec = fs.readFileSync(path.join(dir, r.spec), 'utf8');
    assert.deepStrictEqual(parseTrackerHeaders(spec), { story: '7', caseIds: ['501'] });
    assert.ok(!/\{\{/.test(spec), 'every placeholder replaced');
    assert.strictEqual(r.snapshot.story.id, 7);
    assert.strictEqual(r.snapshot.story.state, 'Ready for QA');
    assert.deepStrictEqual([r.snapshot.task.id, r.snapshot.task.state, r.snapshot.task.completedWork], [8, 'New', 1.5]);
    assert.strictEqual(r.snapshot.caseId, 501);
    assert.strictEqual(r.snapshot.planId, 30);
    assert.deepStrictEqual(snapshotOf(dir), r.snapshot);
    assert.ok(!JSON.stringify(r).includes(ORG_URL) && !JSON.stringify(r).includes(PAT));
  });

  await test('AC6 prepare: a same non-empty value is not a conflict (idempotent); a missing .env line is appended', async () => {
    const w = board();
    const dir = project({ config: { azure: { testPlanId: '30', workflow: { inTestState: 'In Test' } } } });
    fs.writeFileSync(path.join(dir, '.env'), `AZURE_PAT=${PAT}\nAZURE_URL=${ORG_URL}\nAZURE_PROJECT=${PROJECT}\n`);
    const r = await prepare({ project: dir, poolFile: poolFile(), story: 7, caseId: 501, adapter: w.adapter(dir) });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), /^AZURE_TEST_PLAN_ID=30$/m);
  });

  const refusals = [
    ['binding mismatch', () => ({ pool: poolFile({ projectBinding: 'deadbeef0000' }) }), /binding/i],
    ['no binding in the pool', () => ({ pool: poolFile({ projectBinding: undefined }) }), /binding/i],
    ['--case not in the pool', () => ({ pool: poolFile(), caseId: 999 }), /pool/i],
    ['pool has no suite', () => ({ pool: poolFile({ suite: undefined }) }), /suite/i],
    ['pool suite has no planId', () => ({ pool: poolFile({ suite: { planId: null, suiteId: 31 } }) }), /planId|plan/i],
    ['pool has no workflow block', () => ({ pool: poolFile({ workflow: undefined }) }), /workflow/i],
    ['pool workflow lacks a key', () => ({ pool: poolFile({ workflow: { ...WORKFLOW, taskClosedState: '' } }) }), /taskClosedState/],
    ['a different AZURE_TEST_PLAN_ID already set', () => ({ env: 'X=1\n', dirEnv: (t) => t.replace('AZURE_TEST_PLAN_ID=\n', 'AZURE_TEST_PLAN_ID=99\n') }), /AZURE_TEST_PLAN_ID/],
    ['a different azure.testPlanId already set', () => ({ config: { azure: { testPlanId: '99' } } }), /testPlanId/],
    ['a different azure.workflow value already set', () => ({ config: { azure: { workflow: { inTestState: 'Testing' } } } }), /inTestState/],
    ['a non-canonical --story', () => ({ pool: poolFile(), story: '07' }), /story/i],
  ];
  for (const [name, mk, re] of refusals) {
    await test(`AC6 prepare exit 2, nothing written, nothing sent: ${name}`, async () => {
      const w = board();
      const spec = mk();
      const dir = project({ config: spec.config });
      if (spec.dirEnv) fs.writeFileSync(path.join(dir, '.env'), spec.dirEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8')));
      const before = treeOf(dir);
      const r = await prepare({ project: dir, poolFile: spec.pool || poolFile(), story: spec.story || 7, caseId: spec.caseId || 501, adapter: w.adapter(dir) });
      assert.strictEqual(r.exitCode, 2, JSON.stringify(r));
      assert.strictEqual(r.ok, false);
      assert.match(r.error, re);
      assert.deepStrictEqual(treeOf(dir), before, 'nothing written');
      assert.strictEqual(w.calls.length, 0, 'nothing sent');
    });
  }

  const preconditions = [
    ['the story is not in devDoneStates', { story: { id: 7, state: 'Active' } }, /devDoneStates/],
    ['the Test Execution task is absent', { tasks: [{ id: 9, title: '[Testing] Test Creation', state: 'Closed', completed: 2 }] }, /Test Execution/],
    ['the case is not tested-by the story', { testedBy: [502] }, /tested-by|Tested By/i],
  ];
  for (const [name, over, re] of preconditions) {
    await test(`AC6 prepare exit 1 naming the cause: ${name}`, async () => {
      const w = board(over);
      const dir = project();
      const before = treeOf(dir);
      const r = await prepare({ project: dir, poolFile: poolFile(), story: 7, caseId: 501, adapter: w.adapter(dir) });
      assert.strictEqual(r.exitCode, 1, JSON.stringify(r));
      assert.strictEqual(r.ok, false);
      assert.match(r.error, re);
      assert.ok(onlyGets(w));
      assert.deepStrictEqual(treeOf(dir), before, 'a failed precondition leaves the project untouched');
    });
  }

  // ════ verify (AC7) ════
  await test('AC7 verify: all four effects present -> exit 0 with the PASS line; the suite and run are ledgered; GET only', async () => {
    const w = board();
    const p = await prepared(w);
    w.finish();
    w.calls.length = 0;
    const r = await verifyIn(w, p);
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.deepStrictEqual(r.effects, { storyMoved: true, taskClosed: true, suite: true, outcome: true });
    assert.strictEqual(r.line, 'story-spec: PASS — story moved, Test Execution closed (+1.25 h), suite created, outcome Passed recorded');
    assert.deepStrictEqual(r.recorded, { suite: { id: 41, created: true }, run: { id: 700, created: true } });
    assert.ok(w.calls.length > 0 && onlyGets(w), 'no request other than GET');
    const l = gl.readLedger(p.ledgerFile);
    assert.deepStrictEqual(l.entries.map((e) => [e.type, e.id, e.kind, e.disposition, e.planId]),
      [['Test Suite', 41, 'created', 'pending', 30], ['Test Run', 700, 'created', 'pending', undefined]]);
    assert.ok(!JSON.stringify(l).includes('exampleorg'));
  });

  await test('AC7 verify: a re-run is idempotent on the ledger', async () => {
    const w = board();
    const p = await prepared(w);
    w.finish();
    await verifyIn(w, p);
    const first = fs.readFileSync(p.ledgerFile, 'utf8');
    const again = await verifyIn(w, p);
    assert.strictEqual(again.exitCode, 0);
    assert.strictEqual(fs.readFileSync(p.ledgerFile, 'utf8'), first);
  });

  const missing = [
    ['storyMoved', (w) => { w.story.state = 'Ready for QA'; }],
    ['taskClosed', (w) => { w.tasks[0].state = 'Active'; }],
    ['taskClosed', (w) => { w.tasks[0].completed = 1.5 + 1.0; }],
    ['suite', (w) => { w.suites = w.suites.filter((s) => s.requirementId === undefined); }],
    ['outcome', (w) => { w.points[31] = { id: 900, results: { outcome: 'failed', lastTestRunId: 700 } }; }],
  ];
  for (const [effect, breakIt] of missing) {
    await test(`AC7 verify: only ${effect} missing -> exit 1 naming exactly that effect`, async () => {
      const w = board();
      const p = await prepared(w);
      w.finish();
      breakIt(w);
      const r = await verifyIn(w, p);
      assert.strictEqual(r.exitCode, 1, JSON.stringify(r));
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.line, `story-spec: FAIL — missing: ${effect}`);
      const expected = { storyMoved: true, taskClosed: true, suite: true, outcome: true, [effect]: false };
      assert.deepStrictEqual(r.effects, expected);
      assert.ok(onlyGets(w));
    });
  }

  await test('AC7 verify: the created suite and run are ledgered BEFORE a FAIL verdict', async () => {
    const w = board();
    const p = await prepared(w);
    w.finish();
    w.story.state = 'Ready for QA';
    const r = await verifyIn(w, p);
    assert.strictEqual(r.exitCode, 1);
    assert.deepStrictEqual(gl.readLedger(p.ledgerFile).entries.map((e) => `${e.type}:${e.id}`), ['Test Suite:41', 'Test Run:700']);
  });

  await test('AC7 verify: the hours must match snapshot + proposal within 0.005 (and the proposal hours come from the summary)', async () => {
    const w = board();
    const p = await prepared(w, { ms: 5400000 }); // 1.5 h
    w.finish({ hours: 1.5 });
    assert.strictEqual((await verifyIn(w, p)).exitCode, 0);
    w.tasks[0].completed = 3.004; // within tolerance of 3.0
    assert.strictEqual((await verifyIn(w, p)).exitCode, 0);
    w.tasks[0].completed = 3.01;
    const bad = await verifyIn(w, p);
    assert.strictEqual(bad.exitCode, 1);
    assert.strictEqual(bad.line, 'story-spec: FAIL — missing: taskClosed');
  });

  await test('AC7 verify: the outcome follows the proposal (a Blocked scenario expects Blocked, not Passed)', async () => {
    const w = board();
    const p = await prepared(w, { status: 'blocked' });
    w.finish({ outcome: 'blocked' });
    const ok = await verifyIn(w, p);
    assert.strictEqual(ok.exitCode, 0, JSON.stringify(ok));
    assert.match(ok.line, /outcome Blocked recorded$/);
    w.points[31] = { id: 900, results: { outcome: 'passed', lastTestRunId: 700 } };
    assert.strictEqual((await verifyIn(w, p)).line, 'story-spec: FAIL — missing: outcome');
  });

  await test('D2 verify: ambiguous outcome (the point already carried it) passes only with a NEW run id', async () => {
    const stale = () => board({ points: { 31: { id: 900, results: { outcome: 'passed', lastTestRunId: 650 } } } });
    const w = stale();
    const p = await prepared(w);
    w.finish(); // outcome passed, run 700: the Gate E write happened
    const ok = await verifyIn(w, p);
    assert.strictEqual(ok.exitCode, 0, JSON.stringify(ok));
    for (const results of [{ outcome: 'passed', lastTestRunId: 650 }, { outcome: 'passed' }]) {
      const w2 = stale();
      const q = await prepared(w2);
      w2.finish();
      w2.points[31] = { id: 900, results }; // the outcome write failed: the stale outcome is still there
      const r = await verifyIn(w2, q);
      assert.strictEqual(r.exitCode, 1, JSON.stringify(r));
      assert.strictEqual(r.line, 'story-spec: FAIL — missing: outcome');
    }
  });

  await test('D2 verify: a changed outcome with an unreadable run id still passes, with a warning', async () => {
    const w = board();
    const p = await prepared(w);
    w.finish();
    w.points[31] = { id: 900, results: { outcome: 'passed' } };
    const r = await verifyIn(w, p);
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.ok(Array.isArray(r.warnings) && r.warnings.length === 1, JSON.stringify(r));
    assert.strictEqual(r.recorded.run, null);
  });

  await test('AC7 verify: a requirement suite that already existed before the run is "found" and is NOT ledgered (it is not ours to delete)', async () => {
    const w = board({ suites: [{ id: 31, name: 'Pool suite', suiteType: 'staticTestSuite' }, { id: 41, name: 'Story', suiteType: 'requirementTestSuite', requirementId: 7 }] });
    const p = await prepared(w);
    w.finish();
    const r = await verifyIn(w, p);
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.match(r.line, /suite found,/);
    assert.deepStrictEqual(r.recorded.suite, { id: 41, created: false });
    assert.deepStrictEqual(gl.readLedger(p.ledgerFile).entries.map((e) => e.type), ['Test Run']);
  });

  await test('AC7 verify: exit 2 on a sentinel ledger, a missing summary, a missing snapshot — and on a tracker outage, with no URL, org or PAT in the output', async () => {
    const w = board();
    const p = await prepared(w);
    w.finish();
    const sentinel = path.join(tmp(), 'l.json');
    gl.openLedger(sentinel, 'sentinel');
    assert.strictEqual((await verify({ project: p.dir, ledgerFile: sentinel, summaryFile: p.summary, adapter: w.adapter(p.dir) })).exitCode, 2);
    assert.strictEqual((await verify({ project: p.dir, ledgerFile: p.ledgerFile, summaryFile: path.join(p.dir, 'nope.json'), adapter: w.adapter(p.dir) })).exitCode, 2);
    fs.rmSync(path.join(p.dir, '.agentex', 'release-gate', 'story-spec-snapshot.json'));
    assert.strictEqual((await verifyIn(w, p)).exitCode, 2);
    const q = await prepared(board());
    const down = board({ down: true });
    const r = await verify({ project: q.dir, ledgerFile: q.ledgerFile, summaryFile: q.summary, adapter: down.adapter(q.dir) });
    assert.strictEqual(r.exitCode, 2, JSON.stringify(r));
    assert.strictEqual(r.reason, 'tracker');
    const text = JSON.stringify(r);
    assert.ok(!/https?:\/\//.test(text) && !text.includes('exampleorg') && !text.includes(PAT), text);
  });

  // ════ plan + CLI ════
  await test('plan: sends nothing and prints the PLAN line; CLI exit codes (plan 0, usage 2, binding mismatch 2 before any request)', async () => {
    const r = plan({ project: tmp() });
    assert.strictEqual(r.exitCode, 0);
    assert.strictEqual(r.line, 'story-spec: PLAN — sentinel, nothing sent');
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    const dir = project();
    const c = run('plan', '--project', dir);
    assert.strictEqual(c.status, 0, c.stdout + c.stderr);
    assert.strictEqual(JSON.parse(c.stdout.trim()).line, 'story-spec: PLAN — sentinel, nothing sent');
    assert.strictEqual(run('nonsense', '--project', dir).status, 2);
    assert.strictEqual(run('prepare', '--project', dir).status, 2, 'missing flags');
    const bad = run('prepare', '--project', dir, '--pool', poolFile({ projectBinding: 'deadbeef0000' }), '--story', '7', '--case', '501');
    assert.strictEqual(bad.status, 2, bad.stdout + bad.stderr);
    const out = JSON.parse(bad.stdout.trim());
    assert.strictEqual(out.ok, false);
    assert.ok(!bad.stdout.includes(PAT) && !bad.stderr.includes(PAT));
  });

  await test('the template: one scenario, a Story: header and a TestCase: line, generic content, a public target', async () => {
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'story-spec.md'), 'utf8');
    assert.match(text, /^Target: https:\/\/www\.automationexercise\.com\/?$/m);
    assert.match(text, /^Story: \{\{STORY\}\}$/m);
    assert.match(text, /^TestCase: \{\{CASE\}\}$/m);
    assert.strictEqual((text.match(/^\d+\. /gm) || []).length, 1, 'exactly one scenario step');
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
