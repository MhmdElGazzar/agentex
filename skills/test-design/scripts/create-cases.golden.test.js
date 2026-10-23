'use strict';
// Golden (characterization) suite for create-cases.js — the test-design flow's
// mechanics on BOTH providers: story read, dry-run plan, every blocked reason,
// `--execute` all-done and partial. Recorded ONCE from the unmodified script
// (release/1.0.0 @ 6b76912) before the strategy seam was introduced, and never
// re-recorded: outputs, exit codes and the ordered request sequence (method,
// url, body) are pinned byte for byte.
//
// Self-contained on purpose (node: modules + ./create-cases.js only). The only
// expectation edit allowed is the design's NAMED change N1 (USAGE lists the new
// `cases` / `settings` reads, which moves the usage text in A03, A05 only), in
// its own commit.
//
// Run (check mode, the default):  node skills/test-design/scripts/create-cases.golden.test.js
// Record missing expectations:    GOLDEN_RECORD=1 node skills/test-design/scripts/create-cases.golden.test.js
//
// Goldens live in golden/create-cases/{ado,jira}/ — NOT golden/{ado,jira}, which
// testplan.golden.test.js's orphan check walks.
//
// Normalization — exactly two substitutions: the case's temp project dir inside
// any string -> "<CWD>", and the value under any key named "builtAt" ->
// "<BUILT_AT>".
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('./create-cases.js');

const GOLDEN_DIR = path.join(__dirname, 'golden', 'create-cases');
const RECORD = process.env.GOLDEN_RECORD === '1';

let passed = 0; const failures = []; const recorded = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}
const SENTINEL_PAT = 'SENTINEL-PAT-cc-golden-0011223344';
const SENTINEL_JT = 'SENTINEL-JIRA-TOKEN-cc-golden-5566';

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const call = { method: opts.method || 'GET', url: String(url), body: opts.body === undefined ? null : opts.body };
    calls.push(call);
    for (const r of routes) {
      if ((r.method || 'GET') !== call.method) continue;
      if (!call.url.includes(r.match)) continue;
      const status = (typeof r.status === 'function' ? r.status(calls) : r.status) || 200;
      const json = typeof r.json === 'function' ? r.json(calls) : r.json;
      const text = r.text !== undefined ? r.text : JSON.stringify(json ?? {});
      return { ok: status >= 200 && status < 300, status, text: async () => text };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function normalizer(dir) {
  const re = new RegExp(escRe(dir) + '([^\\s"\']*)', 'g');
  const str = (s) => s.replace(re, (_, rest) => '<CWD>' + rest.split(path.sep).join('/'));
  const walk = (v) => {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, val] of Object.entries(v)) o[k] = k === 'builtAt' ? '<BUILT_AT>' : walk(val);
      return o;
    }
    return v;
  };
  return walk;
}

// ── fixtures ──────────────────────────────────────────────────────────────────
const AZ = { azure: { org: 'exampleorg', project: 'Sample Project', assignee: 'qa.engineer@example.com' } };
const AZ_NO_ASSIGNEE = { azure: { org: 'exampleorg', project: 'Sample Project' } };
const AZ_TWO = { azure: { org: 'exampleorg', project: 'Sample Project', assignee: 'qa.one@example.com, qa.two@example.com' } };
const AZ_ENV = `AZURE_PAT=${SENTINEL_PAT}\n`;
const JI = { jira: { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com' } };
const JI_AC = { jira: { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com', acceptanceCriteriaField: 'customfield_10100' } };
const JI_LINK = { jira: { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com', bugLinkType: 'Relates' } };
const JI_TWO = { jira: { site: 'example', project: 'PROJ', assignee: 'qa.one@example.com, qa.two@example.com' } };
const JI_ENV = `JIRA_EMAIL=qa.engineer@example.com\nJIRA_API_TOKEN=${SENTINEL_JT}\n`;

const SPEC_ARG = '{SPEC}'; // replaced with the case's absolute spec path; argv is pinned with the placeholder
const CASES_OK = [
  {
    title: 'SME User || Step5 || user checks the page UI & layout <ok>',
    steps: [
      { type: 'action', text: 'Open the design for reference: https://figma.example.com/f/1' },
      { type: 'action', text: 'Given the customer lands on the homepage & completes Steps 1-4' },
      { type: 'validate', text: 'user checks the stepper < header > content', expected: 'matches the design & the copy' },
    ],
  },
  {
    title: 'SME User || Step5 || user checks the page text',
    steps: [
      { type: 'action', text: 'Given the customer lands on the Step5 page' },
      { type: 'validate', text: 'user checks every label in EN', expected: 'labels match the copy table' },
      { type: 'validate', text: 'user checks every label in AR', expected: 'labels match the copy table' },
    ],
  },
];
const aSpec = (over = {}) => ({ storyId: 101, assignee: 'qa.engineer@example.com', iterationPath: 'WRONG\\FromSpec', areaPath: 'WRONG\\FromSpec', cases: CASES_OK, ...over });
const jSpec = (over = {}) => ({ storyId: 'PROJ-1', assignee: 'qa.engineer@example.com', artifactType: 'Task', linkType: 'Relates', cases: CASES_OK, ...over });

// ADO
const A_STORY = (type = 'User Story') => ({
  id: 101,
  fields: {
    'System.WorkItemType': type,
    'System.Title': 'Capture contact preferences',
    'System.State': 'Active',
    'System.IterationPath': 'Sample Project\\Sprint 9',
    'System.AreaPath': 'Sample Project\\Team Area',
    'System.Description': '<div>desc with <a href="https://figma.example.com/f/1">design</a></div>',
    'Microsoft.VSTS.Common.AcceptanceCriteria': '<div>ACs</div>',
  },
  relations: [{ rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://dev.azure.com/exampleorg/_apis/wit/workItems/555' }],
});
const TC_FIELDS = { value: [
  { referenceName: 'System.Title', alwaysRequired: true },
  { referenceName: 'System.AreaPath' }, { referenceName: 'System.IterationPath' },
  { referenceName: 'System.AssignedTo' }, { referenceName: 'Microsoft.VSTS.TCM.Steps' },
] };
const TC_FIELDS_NO_STEPS = { value: TC_FIELDS.value.filter((f) => f.referenceName !== 'Microsoft.VSTS.TCM.Steps') };
const TC_FIELDS_PICKLIST = { value: TC_FIELDS.value.map((f) => (f.referenceName === 'Microsoft.VSTS.TCM.Steps' ? { ...f, allowedValues: ['only-this'] } : f)) };
const FIELDS_MATCH = '/wit/workitemtypes/Test%20Case/fields';
function aRoutes(extra = []) {
  let created = 7000;
  return [
    ...extra,
    { match: '/wit/workitems/101?', json: A_STORY() },
    { method: 'POST', match: '/wiql', json: { workItems: [] } },
    { match: FIELDS_MATCH, json: TC_FIELDS },
    { method: 'POST', match: 'validateOnly=true', json: {} },
    { method: 'POST', match: '/workitems/$Test%20Case', json: () => ({ id: ++created }) },
  ];
}

// Jira
const J_TYPES = { issueTypes: [
  { id: '10001', name: 'Story', subtask: false },
  { id: '10002', name: 'Sub-task', subtask: true },
  { id: '10003', name: 'Bug', subtask: false },
  { id: '10004', name: 'Task', subtask: false },
] };
const J_TASK_META = { total: 3, fields: [
  { fieldId: 'summary', name: 'Summary', required: true },
  { fieldId: 'description', name: 'Description', required: false },
  { fieldId: 'assignee', name: 'Assignee', required: false },
] };
const J_TASK_META_NO_DESC = { total: 2, fields: J_TASK_META.fields.filter((f) => f.fieldId !== 'description') };
const J_SUBTASK_META = { total: 4, fields: [...J_TASK_META.fields, { fieldId: 'parent', name: 'Parent', required: false }] };
const J_SUBTASK_META_NO_PARENT = { total: 3, fields: J_TASK_META.fields };
const J_STORY = (type = 'Story') => ({
  key: 'PROJ-1',
  fields: { issuetype: { name: type }, summary: 'Capture contact preferences', status: { name: 'In Progress' } },
  renderedFields: {
    description: '<div>desc with <a href="https://figma.example.com/f/1">design</a></div>',
    customfield_10100: '<div>ACs rendered</div>',
  },
});
const J_USER = [{ accountId: 'acc-9', emailAddress: 'qa.engineer@example.com', displayName: 'QA Engineer' }];
function jRoutes(extra = []) {
  let created = 70;
  return [
    ...extra,
    { match: '/rest/api/3/issue/PROJ-1?', json: J_STORY() },
    { method: 'POST', match: '/search/jql', json: { issues: [] } },
    { match: '/issue/createmeta/PROJ/issuetypes/10004', json: J_TASK_META },
    { match: '/issue/createmeta/PROJ/issuetypes/10002', json: J_SUBTASK_META },
    { match: '/issue/createmeta/PROJ/issuetypes', json: J_TYPES },
    { match: '/rest/api/3/user/search', json: J_USER },
    { match: '/rest/api/3/issueLinkType', json: { issueLinkTypes: [{ id: '1', name: 'Relates' }, { id: '2', name: 'Blocks' }] } },
    { method: 'POST', match: '/rest/api/3/issueLink', status: 201, text: '' },
    { method: 'POST', match: '/rest/api/3/issue', json: () => ({ key: `PROJ-${++created}` }) },
  ];
}
const fieldsCalls = (calls) => calls.filter((c) => c.url.includes(FIELDS_MATCH)).length;

const A = (id, argv, extra = {}) => ({ provider: 'ado', id, argv, config: AZ, env: AZ_ENV, spec: aSpec(), routes: () => aRoutes(), ...extra });
const J = (id, argv, extra = {}) => ({ provider: 'jira', id, argv, config: JI, env: JI_ENV, spec: jSpec(), routes: () => jRoutes(), ...extra });
const SPEC = ['--spec', SPEC_ARG];
const EXEC = [...SPEC, '--execute'];

const BAD_TITLES_AND_STEPS = [
  { title: '   ', steps: [{ type: 'action', text: 'x' }] },
  { title: 'Dup title', steps: [{ type: 'action', text: 'x' }] },
  { title: 'Dup title', steps: [{ type: 'action', text: 'x' }] },
  { title: 'No steps key' },
  { title: 'Empty steps', steps: [] },
  { title: 'Bad type', steps: [null, { type: 'click', text: 'x' }] },
  { title: 'No text', steps: [{ type: 'action', text: '  ' }, { type: 'validate', text: 'ok', expected: 'fine' }] },
  { title: 'Validate without expected', steps: [{ type: 'validate', text: 'check it' }] },
];

const CASESLIST = [
  // ── ADO: story read ─────────────────────────────────────────────────────────
  A('A01', ['story', '--id', '101'], { spec: null }),
  A('A02', ['story', '--id', '102'], { spec: null, routes: () => aRoutes([{ match: '/wit/workitems/102?', json: { id: 102, fields: { 'System.WorkItemType': 'Bug', 'System.Title': 'Crash' } } }]) }),
  A('A03', ['story'], { spec: null, routes: () => [] }),
  A('A04', ['story', '--id', '103'], { spec: null, routes: () => aRoutes([{ match: '/wit/workitems/103?', status: 404, text: JSON.stringify({ message: 'not found' }) }]) }),
  // ── ADO: spec read / shape ──────────────────────────────────────────────────
  A('A05', [], { spec: null, routes: () => [] }),
  A('A06', ['--spec', 'missing.json'], { spec: null, routes: () => [] }),
  A('A07', SPEC, { spec: { cases: [] }, routes: () => [] }),
  // ── ADO: dry run ────────────────────────────────────────────────────────────
  A('A08', SPEC),
  A('A09', SPEC, { config: AZ_NO_ASSIGNEE, spec: aSpec({ assignee: undefined }) }),
  A('A10', SPEC, { config: AZ_TWO, spec: aSpec({ assignee: undefined }) }),
  A('A11', SPEC, { routes: () => aRoutes([{ match: '/wit/workitems/101?', json: A_STORY('Bug') }]) }),
  A('A12', SPEC, { spec: aSpec({ storyId: 103 }), routes: () => aRoutes([{ match: '/wit/workitems/103?', status: 404, text: JSON.stringify({ message: 'not found' }) }]) }),
  A('A13', SPEC, { spec: aSpec({ cases: [{ title: '', steps: [{ type: 'action', text: 'x' }] }, { title: 'Same', steps: [{ type: 'action', text: 'x' }] }, { title: 'Same', steps: [{ type: 'action', text: 'x' }] }] }) }),
  A('A14', SPEC, { spec: aSpec({ cases: BAD_TITLES_AND_STEPS.slice(3) }) }),
  A('A15', SPEC, { routes: () => aRoutes([{ method: 'POST', match: '/wiql', json: { workItems: [{ id: 400 }, { id: 401 }] } }]) }),
  A('A16', [...SPEC, '--allow-duplicate'], { routes: () => aRoutes([{ method: 'POST', match: '/wiql', json: { workItems: [{ id: 400 }] } }]) }),
  A('A17', SPEC, { routes: () => aRoutes([{ method: 'POST', match: '/wiql', status: 500, text: 'err' }]) }),
  A('A18', SPEC, { routes: () => aRoutes([{ match: FIELDS_MATCH, json: TC_FIELDS_NO_STEPS }]) }),
  A('A19', SPEC, { routes: () => aRoutes([{ match: FIELDS_MATCH, status: 500, text: 'err' }]) }),
  A('A20', SPEC, { routes: () => aRoutes([
    { method: 'POST', match: 'validateOnly=true', status: 400, text: JSON.stringify({ message: 'TF401320: Rule Error for field Steps' }) },
    { match: FIELDS_MATCH, json: (calls) => (fieldsCalls(calls) > 1 ? TC_FIELDS_PICKLIST : TC_FIELDS) },
  ]) }),
  A('A21', SPEC, { routes: () => aRoutes([{ method: 'POST', match: 'validateOnly=true', status: 400, text: JSON.stringify({ message: 'TF401320: Rule Error' }) }]) }),
  // ── ADO: execute ────────────────────────────────────────────────────────────
  A('A22', EXEC),
  A('A23', EXEC, { routes: () => aRoutes([{ method: 'POST', match: '/workitems/$Test%20Case', status: (calls) => (calls.filter((c) => c.method === 'POST' && c.url.includes('/workitems/$Test%20Case')).length > 1 ? 500 : 200), json: () => ({ id: 7001 }), text: undefined }]) }),
  A('A24', [...SPEC, '--refresh-fields'], { pre: SPEC }),
  A('A25', SPEC, { routes: () => aRoutes([{ match: FIELDS_MATCH, json: TC_FIELDS_PICKLIST }]) }),
  // ── Jira: story read ────────────────────────────────────────────────────────
  J('J01', ['story', '--id', 'PROJ-1'], { spec: null, config: JI_AC }),
  J('J02', ['story', '--id', 'PROJ-1'], { spec: null }),
  J('J03', ['story', '--id', 'PROJ-1'], { spec: null, routes: () => jRoutes([{ match: '/rest/api/3/issue/PROJ-1?', json: J_STORY('Bug') }]) }),
  // ── Jira: Q11 artifact choice ───────────────────────────────────────────────
  J('J04', SPEC, { spec: jSpec({ artifactType: undefined }) }),
  J('J05', SPEC, { spec: jSpec({ artifactType: 'Epic-X' }) }),
  J('J06', SPEC, { routes: () => jRoutes([{ match: '/issue/createmeta/PROJ/issuetypes?', status: 500, text: 'err' }]) }),
  // ── Jira: link type ─────────────────────────────────────────────────────────
  J('J07', SPEC, { spec: jSpec({ linkType: undefined }) }),
  J('J08', SPEC, { spec: jSpec({ linkType: 'Nonexistent' }) }),
  J('J09', SPEC, { routes: () => jRoutes([{ match: '/rest/api/3/issueLinkType', status: 500, text: 'err' }]) }),
  // ── Jira: assignee ──────────────────────────────────────────────────────────
  J('J10', SPEC, { routes: () => jRoutes([{ match: '/rest/api/3/user/search', json: [] }]) }),
  J('J11', SPEC, { routes: () => jRoutes([{ match: '/rest/api/3/user/search', json: [
    { accountId: 'acc-1', emailAddress: 'someone.a@example.com', displayName: 'Someone A' },
    { accountId: 'acc-2', emailAddress: 'someone.b@example.com', displayName: 'Someone B' },
  ] }]) }),
  J('J12', SPEC, { routes: () => jRoutes([{ match: '/rest/api/3/user/search', status: 500, text: 'err' }]) }),
  J('J13', SPEC, { config: JI_TWO, spec: jSpec({ assignee: undefined }) }),
  // ── Jira: story, duplicates ─────────────────────────────────────────────────
  J('J14', SPEC, { routes: () => jRoutes([{ match: '/rest/api/3/issue/PROJ-1?', status: 404, text: JSON.stringify({ errorMessages: ['Issue does not exist'] }) }]) }),
  J('J15', SPEC, { routes: () => jRoutes([{ method: 'POST', match: '/search/jql', json: { issues: [{ key: 'PROJ-71', fields: { summary: CASES_OK[0].title } }] } }]) }),
  J('J16', [...SPEC, '--allow-duplicate'], { routes: () => jRoutes([{ method: 'POST', match: '/search/jql', json: { issues: [{ key: 'PROJ-71', fields: { summary: CASES_OK[0].title } }] } }]) }),
  // ── Jira: create screen ─────────────────────────────────────────────────────
  J('J17', SPEC, { routes: () => jRoutes([{ match: '/issue/createmeta/PROJ/issuetypes/10004', json: J_TASK_META_NO_DESC }]) }),
  J('J18', SPEC, { spec: jSpec({ artifactType: 'Sub-task', linkType: undefined }), routes: () => jRoutes([{ match: '/issue/createmeta/PROJ/issuetypes/10002', json: J_SUBTASK_META_NO_PARENT }]) }),
  J('J19', SPEC, { routes: () => jRoutes([{ match: '/issue/createmeta/PROJ/issuetypes/10004', status: 500, text: 'err' }]) }),
  // ── Jira: dry run / execute ─────────────────────────────────────────────────
  J('J20', SPEC),
  J('J21', SPEC, { spec: jSpec({ artifactType: 'Sub-task', linkType: undefined }) }),
  J('J22', EXEC),
  J('J23', EXEC, { routes: () => jRoutes([{ method: 'POST', match: '/rest/api/3/issueLink', status: 500, text: 'link failed' }]) }),
  J('J24', EXEC, { spec: jSpec({ artifactType: 'Sub-task', linkType: undefined }) }),
  J('J25', SPEC, { spec: jSpec({ cases: BAD_TITLES_AND_STEPS }) }),
  // extras: a blocked reason or branch the matrix does not reach
  J('J26', SPEC, { routes: () => jRoutes([{ match: '/rest/api/3/issue/PROJ-1?', json: J_STORY('Bug') }]) }),
  J('J27', SPEC, { routes: () => jRoutes([{ method: 'POST', match: '/search/jql', status: 500, text: 'err' }]) }),
  J('J28', SPEC, { config: JI_LINK, spec: jSpec({ linkType: undefined }) }),
];

async function runCase(c) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-cc-golden-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify(c.config));
  fs.writeFileSync(path.join(dir, '.env'), c.env);
  const specFile = path.join(dir, '.agentex', 'scratch', 'cases.json');
  if (c.spec) {
    fs.mkdirSync(path.dirname(specFile), { recursive: true });
    fs.writeFileSync(specFile, JSON.stringify(c.spec));
  }
  const real = (argv) => argv.map((a) => (a === SPEC_ARG ? specFile : a === 'missing.json' ? path.join(dir, 'missing.json') : a));
  if (c.pre) await run(real(c.pre), { cwd: dir, fetch: fakeFetch(c.routes()) });
  const f = fakeFetch(c.routes());
  const res = await run(real(c.argv), { cwd: dir, fetch: f });
  const norm = normalizer(dir);
  const raw = JSON.stringify(res.out);
  assert.ok(!raw.includes(SENTINEL_PAT) && !raw.includes(SENTINEL_JT), 'a sentinel credential leaked into the output');
  return { argv: c.argv, code: res.code, out: norm(res.out), requests: f.calls.map((r) => ({ method: r.method, url: r.url, body: r.body })) };
}

(async () => {
  const ids = new Set();
  const seenOut = [];
  for (const c of CASESLIST) {
    const key = `${c.provider}/${c.id}`;
    await test(key, async () => {
      assert.ok(!ids.has(key), `duplicate case id ${key}`);
      ids.add(key);
      const file = path.join(GOLDEN_DIR, c.provider, `${c.id}.json`);
      const actual = await runCase(c);
      seenOut.push(JSON.stringify(actual.out));
      if (!fs.existsSync(file)) {
        if (!RECORD) throw new Error(`no expected file ${path.relative(__dirname, file)} — a missing golden is a FAIL (record with GOLDEN_RECORD=1)`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(actual, null, 2) + '\n', { flag: 'wx' });
        recorded.push(key);
        return;
      }
      const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepStrictEqual(actual.argv, expected.argv, 'argv differs from the recorded case');
      assert.strictEqual(actual.code, expected.code, `exit code ${actual.code} !== recorded ${expected.code}`);
      const a = JSON.stringify(actual.out); const e = JSON.stringify(expected.out);
      if (a !== e) {
        let i = 0; while (i < a.length && a[i] === e[i]) i++;
        throw new Error(`out differs at char ${i}:\n    actual  …${a.slice(Math.max(0, i - 80), i + 120)}\n    expected…${e.slice(Math.max(0, i - 80), i + 120)}`);
      }
      assert.deepStrictEqual(actual.requests, expected.requests, 'request sequence differs');
    });
  }

  await test('every golden file belongs to a case (no orphan expectations)', async () => {
    for (const provider of ['ado', 'jira']) {
      const d = path.join(GOLDEN_DIR, provider);
      if (!fs.existsSync(d)) continue;
      for (const name of fs.readdirSync(d)) {
        assert.ok(ids.has(`${provider}/${name.replace(/\.json$/, '')}`), `orphan golden file ${provider}/${name}`);
      }
    }
  });

  await test('every `reason:` literal in the script (and its strategies) appears in at least one golden', async () => {
    const sources = [path.join(__dirname, 'create-cases.js')];
    const sdir = path.join(__dirname, 'strategies');
    if (fs.existsSync(sdir)) {
      for (const n of fs.readdirSync(sdir)) if (/^[a-z]+\.js$/.test(n) && n !== 'index.js') sources.push(path.join(sdir, n));
    }
    const reasons = new Set();
    for (const s of sources) {
      const src = fs.readFileSync(s, 'utf8');
      for (const m of src.matchAll(/reason:\s*'([a-z-]+)'/g)) reasons.add(m[1]);
      for (const m of src.matchAll(/reason:\s*\w[\w.]*\s*===\s*0\s*\?\s*'([a-z-]+)'\s*:\s*'([a-z-]+)'/g)) { reasons.add(m[1]); reasons.add(m[2]); }
    }
    reasons.add('invalid-value'); // raised by the shared field cache, passed through as r.reason
    assert.ok(reasons.size >= 15, `found only ${reasons.size} reason literals — the grep is broken`);
    const text = seenOut.join('\n');
    const missing = [...reasons].filter((r) => !text.includes(`"reason":"${r}"`));
    assert.deepStrictEqual(missing, [], `reason(s) pinned by no golden: ${missing.join(', ')}`);
  });

  if (recorded.length) console.log(`\nrecorded ${recorded.length} new expectation file(s): ${recorded.join(', ')}`);
  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed (${CASESLIST.length} golden cases)` : `\n${passed} passed (${CASESLIST.length} golden cases)`);
  process.exitCode = failures.length ? 1 : 0;
})();
