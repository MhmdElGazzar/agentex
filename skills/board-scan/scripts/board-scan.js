#!/usr/bin/env node
// board-scan.js — sorts every story of one sprint into a stage, reading the tracker only
// (consolidation-phase2 S-1). The classifier is a script, not prompt text: an ordered rule
// table over many stories, deterministic and testable.
//
//   node board-scan.js scan (--current-sprint [--team "<name>"] [--sprint "<name>"] | --ids <a,b,…>) --out <file>
//   node board-scan.js classify --signals <file> --out <file>     # pure; the test seam, also usable offline
//
// scan reads, all in-process (nothing is spawned):
//   1. create-tasks.js `stories …`   the ONE sprint path. A stop (exit 2: team required,
//                                    several open sprints with candidates…) is relayed as exit 2 plus `stop`.
//   2. tracker.js `relations --kind tested-by`   the test-case count per story. Where the tracker
//                                    cannot read it (Jira) the count is null, a note names the flag
//                                    and the Test Creation task state stands in, marked proxy.
//   3. getStructured(cwd,'workflow') + the estimation task set (enabled [Testing] tasks).
//   4. qa-records.js `list --kind pendingQuestions --status all`   open/resolved per story.
//                                    An unreadable watchlist is exit 0 with `watchlistError`.
// Nothing is written but --out (UTF-8 JSON, <file>.tmp then renamed). Stdout is ONE JSON line
// carrying counts only. Exit 0 ok · 1 tracker error · 2 stop, bad usage or workflow-unset.
//
// Classifier: first match wins. fin(task) = state is taskClosedState or in terminalStates.
//   1 done                 >=1 enabled [Testing] task, all fin          (taskClosedState | terminalStates)
//   2 inQa                 state in qaStates                            (qaStates)
//   3 needsDesignDevDone   no test cases, state in devDoneStates        (devDoneStates)
//   4 needsPrep            no test cases, state in devActiveStates      (devActiveStates)
//   5 readyForExecution    test cases, >=1 task not fin, devDoneStates  (devDoneStates)
//   6 blockedOnDev         (test cases or any [Testing] task), devActiveStates (devActiveStates)
//   7 unclear              anything else; the reason names what is missing
// A rule whose keys are unset is skipped and its keys are listed in unsetKeys. With qaStates,
// devDoneStates and devActiveStates all empty: exit 2 workflow-unset, before any request.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const createTasks = require(path.join(ROOT, 'skills', 'task-estimation', 'scripts', 'create-tasks.js'));
const tracker = require(path.join(ROOT, 'scripts', 'tracker.js'));
const qaRecords = require(path.join(ROOT, 'scripts', 'qa-records.js'));
const ec = require(path.join(ROOT, 'scripts', 'lib', 'estimation_config.js'));
const pc = require(path.join(ROOT, 'scripts', 'lib', 'project_config.js'));

const USAGE = 'usage: board-scan.js scan (--current-sprint [--team "<name>"] [--sprint "<name>"] | --ids <a,b,…>) --out <file> | ' +
  'classify --signals <file> --out <file>';
const BUCKETS = ['done', 'inQa', 'needsDesignDevDone', 'needsPrep', 'readyForExecution', 'blockedOnDev', 'unclear'];
const STORY_KEYS = ['qaStates', 'devDoneStates', 'devActiveStates'];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) out[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
        else { out[a.slice(2)] = next; i++; }
      }
    } else out._.push(a);
  }
  return out;
}

const usageErr = (message) => ({ code: 2, out: { ok: false, reason: 'usage', error: { message: `${message} ${USAGE}` } } });
const list = (v) => (Array.isArray(v) ? v : []);
const setOf = (v) => new Set(list(v));

// ---- the classifier (pure) ---------------------------------------------------
function classify(signals) {
  const wf = (signals && signals.workflow) || {};
  const unsetStoryKeys = STORY_KEYS.filter((k) => list(wf[k]).length === 0);
  if (unsetStoryKeys.length === STORY_KEYS.length) {
    return { ok: false, reason: 'workflow-unset', keys: [...STORY_KEYS],
      error: { message: `none of ${STORY_KEYS.join(', ')} is set in the workflow block — nothing can be classified; set them in config/project.json` } };
  }
  const closed = wf.taskClosedState || '';
  const terminal = setOf(wf.terminalStates);
  const unsetKeys = [...unsetStoryKeys];
  if (!closed && terminal.size === 0) unsetKeys.push('taskClosedState', 'terminalStates'); // rule 1 needs one of the two
  const finishable = Boolean(closed) || terminal.size > 0;
  const fin = (state) => finishable && ((closed && state === closed) || terminal.has(state));
  const qa = setOf(wf.qaStates); const done = setOf(wf.devDoneStates); const active = setOf(wf.devActiveStates);
  const enabled = new Set(Array.isArray(signals.enabledTaskKeys) ? signals.enabledTaskKeys : ec.STARTER_TASKS.filter((t) => t.enabled).map((t) => ec.taskKey(t.name)));

  const buckets = Object.fromEntries(BUCKETS.map((b) => [b, []]));
  const processGaps = [];
  for (const s of list(signals.stories)) {
    if (!s || s.state === undefined || s.state === null || s.testingTasks === null || s.testingTasks === undefined) {
      const why = (s && s.warning) || 'the story state or its [Testing] tasks could not be read';
      buckets.unclear.push({ id: s && s.id, title: (s && s.title) ?? null, state: (s && s.state) ?? null, url: (s && s.url) ?? null,
        testCases: null, testingTasks: [], requirementReview: { state: null }, questions: (s && s.questions) || { open: 0, resolved: 0 },
        reason: `unreadable: ${why}` });
      continue;
    }
    const tasks = s.testingTasks.map((t) => {
      const name = ec.normalizeTaskName(t.name !== undefined ? t.name : t.title);
      return { name, state: t.state === undefined ? null : t.state, finished: Boolean(fin(t.state)), enabled: enabled.has(ec.taskKey(name)) };
    });
    const creation = tasks.find((t) => ec.taskKey(t.name) === 'test creation');
    const proxy = s.testCases === null || s.testCases === undefined;
    const tc = proxy ? (creation && creation.finished ? 1 : 0) : s.testCases;
    const enabledTasks = tasks.filter((t) => t.enabled);
    const state = s.state;
    let bucket = 'unclear';
    if (finishable && enabledTasks.length >= 1 && enabledTasks.every((t) => t.finished)) bucket = 'done';
    else if (qa.has(state)) bucket = 'inQa';
    else if (tc === 0 && done.has(state)) bucket = 'needsDesignDevDone';
    else if (tc === 0 && active.has(state)) bucket = 'needsPrep';
    else if (tc >= 1 && tasks.some((t) => !t.finished) && done.has(state)) bucket = 'readyForExecution';
    else if ((tc >= 1 || tasks.length >= 1) && active.has(state)) bucket = 'blockedOnDev';

    let reason;
    if (bucket === 'unclear') {
      reason = `state "${state}" matches no rule (test cases ${proxy ? `unknown, proxy ${tc ? '>=1' : '0'}` : tc}, [Testing] tasks ${tasks.length}, unfinished ${tasks.filter((t) => !t.finished).length})`;
      if (unsetKeys.length) reason += `; unset keys skipped rules: ${unsetKeys.join(', ')}`;
    } else {
      reason = { done: 'all enabled [Testing] tasks are finished', inQa: 'state is a QA state', needsDesignDevDone: 'dev is done and there are no test cases',
        needsPrep: 'dev is active and there are no test cases', readyForExecution: 'test cases exist, dev is done, a [Testing] task is open',
        blockedOnDev: 'test work is prepared but dev is still active' }[bucket];
    }
    const rr = tasks.find((t) => ec.taskKey(t.name) === 'requirement review');
    buckets[bucket].push({
      id: s.id, title: s.title ?? null, state, url: s.url ?? null,
      testCases: proxy ? null : s.testCases, ...(proxy ? { proxy: true } : {}),
      testingTasks: tasks.map((t) => ({ name: t.name, state: t.state, finished: t.finished })),
      requirementReview: { state: rr ? rr.state : null },
      questions: s.questions || { open: 0, resolved: 0 },
      reason,
    });
    if (!proxy) {
      if (tasks.length >= 1 && tc === 0 && creation && creation.finished) {
        processGaps.push({ id: s.id, gap: 'testing-tasks-no-cases', message: '[Testing] tasks exist and Test Creation is finished, but no test case is linked' });
      } else if (tc >= 1 && tasks.length === 0) {
        processGaps.push({ id: s.id, gap: 'cases-no-testing-tasks', message: 'test cases are linked but the story has no [Testing] task' });
      }
    }
  }
  const counts = {};
  let total = 0;
  for (const b of BUCKETS) { counts[b] = buckets[b].length; total += buckets[b].length; }
  counts.total = total;
  return {
    schemaVersion: 1, ok: true, provider: signals.provider ?? null, scope: signals.scope ?? null,
    unsetKeys, notes: list(signals.notes),
    ...(signals.watchlistError ? { watchlistError: signals.watchlistError } : {}),
    buckets, counts, processGaps,
  };
}

// ---- output ------------------------------------------------------------------
function writeOut(cwd, outArg, doc) {
  const abs = path.resolve(cwd, String(outArg));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const body = JSON.stringify(doc, null, 2);
  fs.writeFileSync(`${abs}.tmp`, body, 'utf8');
  fs.renameSync(`${abs}.tmp`, abs);
  return { ok: true, out: abs, bytes: Buffer.byteLength(body, 'utf8'), counts: doc.counts };
}

// ---- scan --------------------------------------------------------------------
async function scan(args, { cwd, fetch }) {
  if (args.out === undefined || args.out === true) return usageErr('--out <file> is required.');
  const sprint = Boolean(args['current-sprint']);
  const ids = args.ids !== undefined && args.ids !== true ? String(args.ids).split(',').map((x) => x.trim()).filter(Boolean) : null;
  if (sprint === Boolean(ids && ids.length)) return usageErr('give exactly one of --current-sprint or --ids.');

  let workflow; let block;
  try {
    block = pc.detectTrackerBlock(pc.loadProjectConfig(cwd), cwd);
    workflow = pc.getStructured(cwd, 'workflow');
  } catch (e) {
    return { code: 2, out: { ok: false, reason: 'config', error: { message: e.message } } };
  }
  if (!workflow) return { code: 2, out: { ok: false, reason: 'no-tracker', error: { message: 'no tracker (azure or jira block) is configured in config/project.json' } } };
  const gate = classify({ workflow, stories: [] });
  if (!gate.ok) return { code: 2, out: gate };
  const est = ec.loadEstimationConfig(cwd);
  if (est.state === 'invalid') {
    return { code: 2, out: { ok: false, reason: 'estimation-invalid', problems: est.problems, error: { message: `${ec.ESTIMATION_FILE_REL} is invalid — fix it by hand` } } };
  }
  const enabledTaskKeys = (est.state === 'valid' ? est.enabledTasks : ec.STARTER_TASKS.filter((t) => t.enabled)).map((t) => ec.taskKey(t.name));

  const storyArgs = ids
    ? ['stories', '--ids', ids.join(',')]
    : ['stories', '--current-sprint', ...(typeof args.team === 'string' ? ['--team', args.team] : []), ...(typeof args.sprint === 'string' ? ['--sprint', args.sprint] : [])];
  const read = await createTasks.run(storyArgs, { cwd, fetch });
  if (read.code === 2) return { code: 2, out: { ok: false, reason: 'stop', stop: read.out } };
  if (read.code !== 0) return { code: 1, out: { ok: false, reason: 'tracker', error: (read.out && read.out.error) || { message: 'the sprint read failed' } } };
  const stories = read.out.stories || [];
  const notes = [];

  // test-case counts: tested-by relations, one read for every readable story
  const counts = new Map();
  const readable = stories.filter((s) => s && s.state !== undefined && s.state !== null).map((s) => s.id);
  let capability = false;
  if (readable.length) {
    const rel = await tracker.run(['relations', '--id', readable.join(','), '--kind', 'tested-by'], { cwd, fetch });
    const blocked = rel.out && Array.isArray(rel.out.blocked) ? rel.out.blocked[0] : null;
    if (rel.code === 2 && blocked && blocked.reason === 'unsupported-op') {
      capability = true;
      notes.push({ reason: 'capability', flag: 'relations.testedBy',
        message: 'this tracker cannot read the test-case count (capabilities relations.testedBy is false); the Test Creation task state stands in, marked proxy' });
    } else if (rel.code === 2) {
      return { code: 2, out: { ok: false, reason: 'stop', stop: rel.out } };
    } else if (rel.code !== 0) {
      return { code: 1, out: { ok: false, reason: 'tracker', error: (rel.out && rel.out.error) || { message: 'the relations read failed' } } };
    } else {
      for (const it of rel.out.items || []) counts.set(String(it.id), (it.relations || []).filter((r) => r.kind === 'tested-by').length);
    }
  }

  // watchlist: open/resolved questions per story
  let watchlistError = null; const byRef = new Map();
  const wl = await qaRecords.run(['list', '--kind', 'pendingQuestions', '--status', 'all'], { cwd });
  if (wl.code !== 0) {
    watchlistError = (wl.out && wl.out.error && wl.out.error.message) || 'the watchlist could not be read';
    notes.push({ reason: 'watchlist', message: watchlistError });
  } else {
    for (const e of wl.out.entries || []) {
      const k = String(e.ref);
      const c = byRef.get(k) || { open: 0, resolved: 0 };
      if (e.status === 'resolved') c.resolved++; else c.open++;
      byRef.set(k, c);
    }
  }

  const rows = stories.map((s) => {
    if (!s || s.state === undefined || s.state === null) return { id: s && s.id, warning: s && s.warning };
    return {
      id: s.id, title: s.title, state: s.state, url: s.url,
      testCases: capability ? null : (counts.has(String(s.id)) ? counts.get(String(s.id)) : 0),
      testingTasks: s.existingTestingTasks === null || s.existingTestingTasks === undefined ? null
        : s.existingTestingTasks.map((t) => ({ name: t.title, state: t.state })),
      questions: watchlistError ? { open: null, resolved: null } : (byRef.get(String(s.id)) || { open: 0, resolved: 0 }),
      ...(s.warning ? { warning: s.warning } : {}),
    };
  });
  const scope = ids ? { mode: 'ids', ids }
    : { mode: 'current-sprint', ...(typeof args.team === 'string' ? { team: args.team } : {}), ...(typeof args.sprint === 'string' ? { sprint: args.sprint } : {}) };
  const doc = classify({ provider: block, scope, workflow, enabledTaskKeys, notes, watchlistError, stories: rows });
  try { return { code: 0, out: writeOut(cwd, args.out, doc) }; }
  catch (e) { return { code: 1, out: { ok: false, reason: 'io', error: { message: `could not write --out: ${e.message}` } } }; }
}

// ---- classify (CLI) ----------------------------------------------------------
function classifyCli(args, { cwd }) {
  if (typeof args.signals !== 'string' || typeof args.out !== 'string') return usageErr('--signals <file> and --out <file> are required.');
  let signals;
  try { signals = JSON.parse(fs.readFileSync(path.resolve(cwd, args.signals), 'utf8')); }
  catch (e) { return usageErr(`could not read --signals: ${e.message}.`); }
  const doc = classify(signals);
  if (!doc.ok) return { code: 2, out: doc };
  try { return { code: 0, out: writeOut(cwd, args.out, doc) }; }
  catch (e) { return { code: 1, out: { ok: false, reason: 'io', error: { message: `could not write --out: ${e.message}` } } }; }
}

// run(argv, { cwd, fetch }): the seams are for tests; the CLI passes none.
async function run(argv, { cwd = process.cwd(), fetch } = {}) {
  const args = parseArgs(argv);
  try {
    if (args._[0] === 'scan') return await scan(args, { cwd, fetch });
    if (args._[0] === 'classify') return classifyCli(args, { cwd });
    return usageErr('unknown or missing subcommand.');
  } catch (e) {
    return { code: e && e.exitCode === 2 ? 2 : 1, out: { ok: false, reason: 'error', error: { message: e && e.message ? e.message : String(e) } } };
  }
}

module.exports = { run, classify, BUCKETS };

if (require.main === module) {
  run(process.argv.slice(2)).then(({ code, out }) => {
    console.log(JSON.stringify(out));
    // After a fetch, force-exiting crashes libuv on Windows (open undici handles).
    // Print, set the exit code, and let the event loop drain instead.
    process.exitCode = code;
  });
}
