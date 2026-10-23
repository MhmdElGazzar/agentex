'use strict';
// Tests for board-scan.js — the read-only sprint classifier (consolidation-phase2 S-1).
//   classify : the 7-bucket truth table (pure, first match wins), unset-key skips,
//              the workflow-unset stop, the Jira proxy, process gaps
//   scan     : ONE sprint read through create-tasks.js `stories` plus the tested-by
//              relations read and the watchlist list, all in-process with an injected
//              fake fetch; ADO and Jira request logs; read-only; --out only write;
//              a relayed several-sprints stop; the watchlistError path
//   safety   : sentinel credentials in zero bytes of output, one JSON line, no
//              child_process or process.exit in the delivered script
// Run: node skills/board-scan/scripts/board-scan.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'board-scan.js');
const { run, classify } = require('./board-scan.js');
const createTasks = require(path.join(__dirname, '..', '..', 'task-estimation', 'scripts', 'create-tasks.js'));
const tracker = require(path.join(__dirname, '..', '..', '..', 'scripts', 'tracker.js'));
const qaRecords = require(path.join(__dirname, '..', '..', '..', 'scripts', 'qa-records.js'));

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}
const SENTINEL_PAT = 'SENTINEL-PAT-boardscan-00112233445566778899';
const SENTINEL_JT = 'SENTINEL-JIRA-TOKEN-boardscan-22334455';

// ── the classifier ───────────────────────────────────────────────────────────
const W = {
  devDoneStates: ['Ready for QA'], devActiveStates: ['In Dev'], qaStates: ['In QA'],
  terminalStates: ['Closed'], taskClosedState: 'Done',
};
const T = (name, state) => ({ name: `[Testing] ${name}`, state });
const S = (id, state, testCases, tasks = [], extra = {}) => ({
  id, title: `Story ${id}`, state, url: `https://example.test/${id}`, testCases, testingTasks: tasks,
  questions: { open: 0, resolved: 0 }, ...extra,
});
const sig = (stories, workflow = W, extra = {}) => ({ provider: 'azure', scope: { mode: 'ids', ids: stories.map((s) => s.id) }, workflow, stories, ...extra });
const bucketOf = (res, id) => Object.keys(res.buckets).find((b) => res.buckets[b].some((r) => String(r.id) === String(id)));

test('classify: each of the seven buckets, one fixture each', () => {
  const res = classify(sig([
    S(1, 'In Dev', 2, [T('Test Execution', 'Done'), T('Test Creation', 'Closed')]),     // done (Done and a terminal state)
    S(2, 'In QA', 1, [T('Test Execution', 'Active')]),                                 // inQa
    S(3, 'Ready for QA', 0, []),                                                       // needsDesignDevDone
    S(4, 'In Dev', 0, []),                                                             // needsPrep
    S(5, 'Ready for QA', 3, [T('Test Execution', 'Active')]),                          // readyForExecution
    S(6, 'In Dev', 2, [T('Test Execution', 'Active')]),                                // blockedOnDev
    S(7, 'Somewhere Else', 0, []),                                                     // unclear
  ]));
  assert.deepStrictEqual(
    [1, 2, 3, 4, 5, 6, 7].map((i) => bucketOf(res, i)),
    ['done', 'inQa', 'needsDesignDevDone', 'needsPrep', 'readyForExecution', 'blockedOnDev', 'unclear']);
  assert.deepStrictEqual(res.counts, { done: 1, inQa: 1, needsDesignDevDone: 1, needsPrep: 1, readyForExecution: 1, blockedOnDev: 1, unclear: 1, total: 7 });
  assert.deepStrictEqual(res.unsetKeys, []);
  assert.strictEqual(res.schemaVersion, 1);
});

test('classify: first match wins: done beats inQa, inQa beats the dev rules', () => {
  const overlap = { ...W, qaStates: ['In QA', 'Ready for QA'] };
  const res = classify(sig([
    S(1, 'In QA', 1, [T('Test Execution', 'Done')]),
    S(2, 'Ready for QA', 0, []),
  ], overlap));
  assert.strictEqual(bucketOf(res, 1), 'done');
  assert.strictEqual(bucketOf(res, 2), 'inQa');
});

test('classify: needsPrep beats blockedOnDev when there are no test cases', () => {
  const res = classify(sig([S(1, 'In Dev', 0, [T('Test Execution', 'Active')])]));
  assert.strictEqual(bucketOf(res, 1), 'needsPrep');
});

test('classify: done needs at least one enabled [Testing] task, all finished', () => {
  const res = classify(sig([
    S(1, 'In Dev', 0, []),                                               // no tasks: not done
    S(2, 'Closed', 0, [T('Test Execution', 'Done'), T('Test Creation', 'Active')]), // one open
    S(3, 'Closed', 0, [T('Custom Disabled Thing', 'Done')]),             // not an enabled task
  ]));
  assert.notStrictEqual(bucketOf(res, 1), 'done');
  assert.notStrictEqual(bucketOf(res, 2), 'done');
  assert.notStrictEqual(bucketOf(res, 3), 'done');
});

test('classify: enabledTaskKeys from the signals decide which tasks count', () => {
  const res = classify(sig([S(1, 'In Dev', 0, [T('Custom Thing', 'Done')])], W, { enabledTaskKeys: ['custom thing'] }));
  assert.strictEqual(bucketOf(res, 1), 'done');
});

test('classify: a task is finished at taskClosedState or any terminal state, nothing else', () => {
  const res = classify(sig([
    S(1, 'In Dev', 1, [T('Test Execution', 'Done')]),
    S(2, 'In Dev', 1, [T('Test Execution', 'Closed')]),
    S(3, 'In Dev', 1, [T('Test Execution', 'done')]),   // exact match only, never guessed
  ]));
  assert.strictEqual(bucketOf(res, 1), 'done');
  assert.strictEqual(bucketOf(res, 2), 'done');
  assert.strictEqual(bucketOf(res, 3), 'blockedOnDev');
  const row = res.buckets.done[0];
  assert.deepStrictEqual(row.testingTasks, [{ name: 'Test Execution', state: 'Done', finished: true }]);
});

test('classify: readyForExecution needs test cases, an unfinished task and devDone', () => {
  const res = classify(sig([
    S(1, 'Ready for QA', 2, []),                      // no task at all: unclear, not ready
    S(2, 'Ready for QA', 2, [T('Test Execution', 'Active')]),
  ]));
  assert.strictEqual(bucketOf(res, 1), 'unclear');
  assert.strictEqual(bucketOf(res, 2), 'readyForExecution');
});

test('classify: an unset qaStates skips only rule 2 and names the key', () => {
  const res = classify(sig([S(1, 'In QA', 1, [T('Test Execution', 'Active')]), S(2, 'In Dev', 0, [])], { ...W, qaStates: [] }));
  assert.deepStrictEqual(res.unsetKeys, ['qaStates']);
  assert.strictEqual(bucketOf(res, 1), 'unclear');
  assert.ok(res.buckets.unclear[0].reason.includes('qaStates'), res.buckets.unclear[0].reason);
  assert.strictEqual(bucketOf(res, 2), 'needsPrep');   // the other rules still run
});

test('classify: an unset devDoneStates skips rules 3 and 5; devActiveStates skips 4 and 6', () => {
  const a = classify(sig([S(1, 'Ready for QA', 0, []), S(2, 'In Dev', 0, [])], { ...W, devDoneStates: [] }));
  assert.deepStrictEqual(a.unsetKeys, ['devDoneStates']);
  assert.strictEqual(bucketOf(a, 1), 'unclear');
  assert.strictEqual(bucketOf(a, 2), 'needsPrep');
  const b = classify(sig([S(1, 'In Dev', 0, []), S(2, 'In Dev', 2, [T('Test Execution', 'Active')])], { ...W, devActiveStates: [] }));
  assert.deepStrictEqual(b.unsetKeys, ['devActiveStates']);
  assert.strictEqual(bucketOf(b, 1), 'unclear');
  assert.strictEqual(bucketOf(b, 2), 'unclear');
});

test('classify: rule 1 runs on terminalStates alone, and is skipped (both keys named) when neither is set', () => {
  const onlyTerminal = classify(sig([S(1, 'In Dev', 1, [T('Test Execution', 'Closed')])], { ...W, taskClosedState: '' }));
  assert.strictEqual(bucketOf(onlyTerminal, 1), 'done');
  assert.deepStrictEqual(onlyTerminal.unsetKeys, []);
  const none = classify(sig([S(1, 'In Dev', 1, [T('Test Execution', 'Done')])], { ...W, taskClosedState: '', terminalStates: [] }));
  assert.strictEqual(bucketOf(none, 1), 'blockedOnDev');
  assert.deepStrictEqual(none.unsetKeys, ['taskClosedState', 'terminalStates']);
});

test('classify: no story-state key set is a workflow-unset stop (exit 2 shape)', () => {
  const r = classify(sig([S(1, 'In Dev', 0, [])], { taskClosedState: 'Done', terminalStates: ['Closed'] }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'workflow-unset');
  assert.deepStrictEqual(r.keys, ['qaStates', 'devDoneStates', 'devActiveStates']);
});

test('classify: a null test-case count uses the Test Creation task as a marked proxy', () => {
  const res = classify(sig([
    S(1, 'Ready for QA', null, [T('Test Creation', 'Done'), T('Test Execution', 'Active')]),
    S(2, 'Ready for QA', null, [T('Test Creation', 'Active'), T('Test Execution', 'Active')]),
    S(3, 'Ready for QA', null, []),
  ]));
  assert.strictEqual(bucketOf(res, 1), 'readyForExecution');
  assert.strictEqual(res.buckets.readyForExecution[0].proxy, true);
  assert.strictEqual(res.buckets.readyForExecution[0].testCases, null);
  assert.strictEqual(bucketOf(res, 2), 'needsDesignDevDone');
  assert.strictEqual(bucketOf(res, 3), 'needsDesignDevDone');
  assert.strictEqual(res.buckets.needsDesignDevDone[0].proxy, true);
});

test('classify: processGaps flag tasks with no cases once Test Creation is finished, and cases with no tasks', () => {
  const res = classify(sig([
    S(1, 'In Dev', 0, [T('Test Creation', 'Done'), T('Test Execution', 'Active')]),
    S(2, 'In Dev', 3, []),
    S(3, 'In Dev', 0, [T('Test Creation', 'Active')]),   // creation not finished: no gap
    S(4, 'In Dev', null, [T('Test Creation', 'Done')]),  // proxy: never a gap
  ]));
  assert.deepStrictEqual(res.processGaps.map((g) => [String(g.id), g.gap]),
    [['1', 'testing-tasks-no-cases'], ['2', 'cases-no-testing-tasks']]);
});

test('classify: requirementReview and questions ride on the row', () => {
  const res = classify(sig([S(1, 'In Dev', 0, [T('Requirement Review', 'Done'), T('Test Execution', 'Active')], { questions: { open: 2, resolved: 1 } })]));
  const row = res.buckets.needsPrep[0];
  assert.deepStrictEqual(row.requirementReview, { state: 'Done' });
  assert.deepStrictEqual(row.questions, { open: 2, resolved: 1 });
  assert.strictEqual(typeof row.reason, 'string');
});

test('classify: an unreadable story or a failed children scan is unclear with the reason', () => {
  const res = classify(sig([
    { id: 9, warning: 'could not be read: boom' },
    S(10, 'In Dev', 0, null, { warning: 'existing-children scan failed' }),
  ]));
  assert.strictEqual(bucketOf(res, 9), 'unclear');
  assert.strictEqual(bucketOf(res, 10), 'unclear');
  assert.ok(res.buckets.unclear.find((r) => r.id === 9).reason.includes('boom'));
});

// ── scan fixtures ────────────────────────────────────────────────────────────
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const call = { method: opts.method || 'GET', url: String(url), body: opts.body === undefined ? null : opts.body };
    calls.push(call);
    for (const r of routes) {
      if ((r.method || 'GET') !== call.method) continue;
      if (!call.url.includes(r.match)) continue;
      if (r.bodyMatch && !(typeof call.body === 'string' && call.body.includes(r.bodyMatch))) continue;
      const status = r.status || 200;
      const text = r.text !== undefined ? r.text : JSON.stringify(r.json ?? {});
      return { ok: status < 300, status, text: async () => text };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

const WF = { devDoneStates: ['Ready for QA'], devActiveStates: ['In Dev'], qaStates: ['In QA'], terminalStates: ['Closed'], taskClosedState: 'Done' };
const AZ = { org: 'exampleorg', project: 'Sample Project', team: 'Sample Team', assignee: 'qa.engineer@example.com', workflow: WF };
const JI = { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com', workflow: WF };
const REL = (rel, id) => ({ rel, url: `https://dev.azure.com/exampleorg/_apis/wit/workItems/${id}` });
const ADO_STORY = (id, state, title, relations) => ({
  id,
  fields: {
    'System.WorkItemType': 'User Story', 'System.Title': title, 'System.State': state,
    'System.IterationPath': 'Sample Project\\Sprint 9', 'System.AreaPath': 'Sample Project\\Team Area',
  },
  ...(relations ? { relations } : {}),
});
const ADO_TASK = (id, title, state) => ({ id, fields: { 'System.WorkItemType': 'Task', 'System.Title': title, 'System.State': state } });
const TITLE_103 = 'قصة اختبار ١٠٣ — ünïcode';
function adoRoutes() {
  return [
    { method: 'POST', match: '/wiql', json: { workItems: [{ id: 101 }, { id: 102 }, { id: 103 }] } },
    { match: '/wit/workitems/101?', json: ADO_STORY(101, 'In Dev', 'Story 101') },
    { match: '/wit/workitems/102?', json: ADO_STORY(102, 'Ready for QA', 'Story 102', [
      REL('System.LinkTypes.Hierarchy-Forward', 555), REL('System.LinkTypes.Hierarchy-Forward', 556),
      REL('Microsoft.VSTS.Common.TestedBy-Forward', 701),
    ]) },
    { match: '/wit/workitems/103?', json: ADO_STORY(103, 'In QA', TITLE_103) },
    { match: '/wit/workitems/555?', json: ADO_TASK(555, '[Testing] Test Execution', 'Active') },
    { match: '/wit/workitems/556?', json: ADO_TASK(556, '[Testing] Test Creation', 'Closed') },
    { method: 'POST', match: '/workitemsbatch', json: { value: [
      { id: 701, fields: { 'System.WorkItemType': 'Test Case', 'System.Title': 'A case', 'System.State': 'Design' } },
    ] } },
  ];
}
const J_STORY = (key, status, subtasks = [], sprints) => ({
  key,
  fields: {
    issuetype: { name: 'Story' }, summary: `Story ${key}`, status: { name: status },
    customfield_10020: sprints || [{ id: 7, name: 'Sprint 7', state: 'active' }], subtasks,
  },
  renderedFields: {},
});
function jiraRoutes(extra = []) {
  return [
    ...extra,
    { match: '/rest/api/3/field', json: [{ id: 'summary', name: 'Summary' }, { id: 'customfield_10020', name: 'Sprint' }] },
    { match: '/rest/api/3/issue/PROJ-1?', json: J_STORY('PROJ-1', 'In Dev') },
    { match: '/rest/api/3/issue/PROJ-2?', json: J_STORY('PROJ-2', 'Ready for QA', [
      { key: 'PROJ-55', fields: { summary: '[Testing] Test Creation', status: { name: 'Done' } } },
      { key: 'PROJ-56', fields: { summary: '[Testing] Test Execution', status: { name: 'To Do' } } },
    ]) },
  ];
}

function project({ config, env, files = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-scan-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, '.env'), env);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const adoProject = (over = {}) => project({ config: { azure: AZ, ...over }, env: `AZURE_PAT=${SENTINEL_PAT}\n` });
const jiraProject = (over = {}) => project({ config: { jira: JI, ...over }, env: `JIRA_EMAIL=qa.engineer@example.com\nJIRA_API_TOKEN=${SENTINEL_JT}\n` });

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(path.relative(dir, p).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}
const OUT_REL = '.agentex/scratch/board-scan/scan.json';
const readOut = (dir) => JSON.parse(fs.readFileSync(path.join(dir, OUT_REL), 'utf8'));
const WRITE_METHODS = new Set(['PATCH', 'PUT', 'DELETE']);

(async () => {
  await test('scan (ADO, current sprint): one classified row per story; stdout counts only; --out round-trips non-ASCII', async () => {
    const dir = adoProject();
    await qaRecords.run(['append', '--kind', 'pendingQuestions', '--ref', '102', '--text', 'Story 102, point 1: what happens on timeout?'], { cwd: dir });
    const fetch = fakeFetch(adoRoutes());
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch });
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.deepStrictEqual(Object.keys(r.out).sort(), ['bytes', 'counts', 'ok', 'out']);
    assert.strictEqual(r.out.out, path.join(dir, OUT_REL));
    assert.strictEqual(r.out.counts.total, 3);
    const doc = readOut(dir);
    assert.strictEqual(doc.schemaVersion, 1);
    assert.strictEqual(doc.provider, 'azure');
    assert.deepStrictEqual(doc.scope, { mode: 'current-sprint' });
    assert.deepStrictEqual(doc.unsetKeys, []);
    assert.deepStrictEqual(doc.buckets.needsPrep.map((x) => x.id), [101]);
    assert.deepStrictEqual(doc.buckets.readyForExecution.map((x) => x.id), [102]);
    assert.deepStrictEqual(doc.buckets.inQa.map((x) => x.id), [103]);
    assert.strictEqual(doc.buckets.inQa[0].title, TITLE_103);
    const ready = doc.buckets.readyForExecution[0];
    assert.strictEqual(ready.testCases, 1);
    assert.ok(!('proxy' in ready));
    assert.deepStrictEqual(ready.questions, { open: 1, resolved: 0 });
    assert.deepStrictEqual(ready.testingTasks.map((t) => [t.name, t.finished]), [['Test Execution', false], ['Test Creation', true]]);
    assert.ok(!JSON.stringify(r.out).includes('Story 102'), 'stdout carried a story');
    assert.ok(fs.readFileSync(path.join(dir, OUT_REL), 'utf8').includes(TITLE_103), 'raw bytes keep the UTF-8 title');
  });

  await test('scan (ADO): reads only; the log is the stories read plus the tested-by relations read; no write route', async () => {
    const dir = adoProject();
    const a = fakeFetch(adoRoutes());
    const stories = await createTasks.run(['stories', '--current-sprint'], { cwd: dir, fetch: a });
    const ids = stories.out.stories.map((s) => s.id).join(',');
    const b = fakeFetch(adoRoutes());
    await tracker.run(['relations', '--id', ids, '--kind', 'tested-by'], { cwd: dir, fetch: b });
    const c = fakeFetch(adoRoutes());
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch: c });
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(c.calls, [...a.calls, ...b.calls]);
    for (const call of c.calls) {
      assert.ok(!WRITE_METHODS.has(call.method), `${call.method} ${call.url}`);
      if (call.method === 'POST') assert.ok(/\/wiql|\/workitemsbatch/.test(call.url), `unexpected POST ${call.url}`);
    }
  });

  await test('scan: the only file written is --out (no leftover .tmp, no other path)', async () => {
    const dir = adoProject();
    const before = listFiles(dir);
    const r = await run(['scan', '--ids', '101,102', '--out', OUT_REL], { cwd: dir, fetch: fakeFetch(adoRoutes()) });
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(listFiles(dir), [...before, OUT_REL].sort());
    assert.deepStrictEqual(readOut(dir).scope, { mode: 'ids', ids: ['101', '102'] });
  });

  await test('scan: no sentinel credential in stdout or in the --out file', async () => {
    const dir = adoProject();
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch: fakeFetch(adoRoutes()) });
    const all = JSON.stringify(r.out) + fs.readFileSync(path.join(dir, OUT_REL), 'utf8');
    assert.ok(!all.includes(SENTINEL_PAT));
  });

  await test('scan: workflow-unset is exit 2 naming the keys, with zero requests and no file', async () => {
    const dir = adoProject({ azure: { ...AZ, workflow: {} } });
    const fetch = fakeFetch(adoRoutes());
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch });
    assert.strictEqual(r.code, 2);
    assert.strictEqual(r.out.reason, 'workflow-unset');
    assert.deepStrictEqual(r.out.keys, ['qaStates', 'devDoneStates', 'devActiveStates']);
    assert.strictEqual(fetch.calls.length, 0);
    assert.ok(!fs.existsSync(path.join(dir, OUT_REL)));
  });

  await test('scan: an unset qaStates is named in unsetKeys and the other rules still run', async () => {
    const dir = adoProject({ azure: { ...AZ, workflow: { ...WF, qaStates: [] } } });
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch: fakeFetch(adoRoutes()) });
    assert.strictEqual(r.code, 0);
    const doc = readOut(dir);
    assert.deepStrictEqual(doc.unsetKeys, ['qaStates']);
    assert.deepStrictEqual(doc.buckets.unclear.map((x) => x.id), [103]);
    assert.deepStrictEqual(doc.buckets.needsPrep.map((x) => x.id), [101]);
  });

  await test('scan (Jira): test-case count is null, the flag is named, the Test Creation state stands in as a proxy', async () => {
    const dir = jiraProject();
    const a = fakeFetch(jiraRoutes());
    await createTasks.run(['stories', '--ids', 'PROJ-1,PROJ-2'], { cwd: dir, fetch: a });
    const c = fakeFetch(jiraRoutes());
    const r = await run(['scan', '--ids', 'PROJ-1,PROJ-2', '--out', OUT_REL], { cwd: dir, fetch: c });
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.deepStrictEqual(c.calls, a.calls, 'the tested-by relation is refused before any request');
    for (const call of c.calls) assert.ok(!WRITE_METHODS.has(call.method) && call.method !== 'POST' || /search\/jql/.test(call.url), call.url);
    const doc = readOut(dir);
    assert.ok(doc.notes.some((n) => n.reason === 'capability' && n.flag === 'relations.testedBy'), JSON.stringify(doc.notes));
    const row = doc.buckets.readyForExecution[0];
    assert.strictEqual(row.id, 'PROJ-2');
    assert.strictEqual(row.testCases, null);
    assert.strictEqual(row.proxy, true);
    assert.deepStrictEqual(doc.buckets.needsPrep.map((x) => x.id), ['PROJ-1']);
    assert.ok(!JSON.stringify(r.out).includes(SENTINEL_JT));
  });

  await test('scan (Jira): a several-sprints stop is relayed as exit 2 with its candidates; nothing written', async () => {
    const dir = jiraProject();
    const two = [
      J_STORY('PROJ-9', 'In Dev', [], [{ id: 6, name: 'Sprint 6', state: 'closed' }, { id: 8, name: 'Sprint 8', state: 'active' }]),
      J_STORY('PROJ-1', 'In Dev', [], [{ id: 7, name: 'Sprint 7', state: 'active' }]),
    ];
    const fetch = fakeFetch(jiraRoutes([{ method: 'POST', match: '/search/jql', json: { issues: two } }]));
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch });
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.strictEqual(r.out.ok, false);
    assert.strictEqual(r.out.stop.blocked[0].reason, 'multiple-open-sprints');
    assert.deepStrictEqual(r.out.stop.blocked[0].options, ['Sprint 7', 'Sprint 8']);
    assert.ok(!fs.existsSync(path.join(dir, OUT_REL)));
  });

  await test('scan (ADO): a team-required stop is relayed as exit 2', async () => {
    const dir = adoProject({ azure: { ...AZ, team: undefined } });
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch: fakeFetch(adoRoutes()) });
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.ok(r.out.stop, 'the stop is carried');
  });

  await test('scan: a tracker failure on the sprint read is exit 1 with the error quoted', async () => {
    const dir = adoProject();
    const routes = [{ method: 'POST', match: '/wiql', status: 401, text: 'unauthorized' }, ...adoRoutes()];
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch: fakeFetch(routes) });
    assert.strictEqual(r.code, 1, JSON.stringify(r.out));
    assert.strictEqual(r.out.ok, false);
    assert.ok(r.out.error && r.out.error.message);
  });

  await test('scan: an unreadable watchlist gives exit 0 with watchlistError, never a silent zero', async () => {
    const dir = adoProject({ qaRecords: { pendingQuestions: 'qa-watchlist/bad.txt' } });
    const r = await run(['scan', '--current-sprint', '--out', OUT_REL], { cwd: dir, fetch: fakeFetch(adoRoutes()) });
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    const doc = readOut(dir);
    assert.strictEqual(typeof doc.watchlistError, 'string');
    assert.ok(doc.notes.some((n) => n.reason === 'watchlist'));
    for (const row of Object.values(doc.buckets).flat()) assert.deepStrictEqual(row.questions, { open: null, resolved: null });
  });

  await test('scan: bad usage is exit 2 before any request (no --out, no scope, unknown subcommand)', async () => {
    const dir = adoProject();
    for (const argv of [['scan', '--current-sprint'], ['scan', '--out', OUT_REL], ['nope'], []]) {
      const fetch = fakeFetch(adoRoutes());
      const r = await run(argv, { cwd: dir, fetch });
      assert.strictEqual(r.code, 2, argv.join(' '));
      assert.strictEqual(fetch.calls.length, 0);
    }
  });

  await test('classify CLI: reads --signals, writes --out, one JSON line, exit 0; the same unset stop exits 2', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-scan-cli-'));
    const signals = path.join(dir, 'signals.json');
    fs.writeFileSync(signals, JSON.stringify(sig([S(1, 'In Dev', 0, [])])));
    const out = path.join(dir, 'nested', 'out.json');
    const p = spawnSync(process.execPath, [SCRIPT, 'classify', '--signals', signals, '--out', out], { cwd: dir, encoding: 'utf8' });
    assert.strictEqual(p.status, 0, p.stderr);
    assert.strictEqual(p.stdout.trim().split('\n').length, 1);
    const line = JSON.parse(p.stdout);
    assert.strictEqual(line.ok, true);
    assert.strictEqual(line.counts.needsPrep, 1);
    assert.strictEqual(JSON.parse(fs.readFileSync(out, 'utf8')).buckets.needsPrep[0].id, 1);
    fs.writeFileSync(signals, JSON.stringify(sig([S(1, 'In Dev', 0, [])], {})));
    const q = spawnSync(process.execPath, [SCRIPT, 'classify', '--signals', signals, '--out', out], { cwd: dir, encoding: 'utf8' });
    assert.strictEqual(q.status, 2);
    assert.strictEqual(JSON.parse(q.stdout).reason, 'workflow-unset');
  });

  await test('the CLI with no arguments is one JSON line and exit 2', () => {
    const p = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', cwd: os.tmpdir() });
    assert.strictEqual(p.status, 2);
    assert.strictEqual(JSON.parse(p.stdout).ok, false);
  });

  await test('the script spawns nothing, never calls process.exit and has no --execute surface', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    assert.ok(!/child_process/.test(src));
    assert.ok(!/process\.exit\(/.test(src));
    assert.ok(!/execute/.test(src.replace(/\/\/.*$/gm, '')));
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
})();
