'use strict';
// Golden (characterization) suite for bug-report.js on Azure DevOps — recorded ONCE from the
// unmodified script at 6b76912, before any refactor, and never re-recorded. Every step of
// every case pins, byte for byte: JSON.stringify(out), the exit code, the ordered request
// sequence the script sent to the fake fetch (method, url, body) and the plan artifact it
// wrote. A later package that moves one of them has broken the ADO path.
//
// Self-contained on purpose: it imports only node: modules, ./bug-report.js `run` and
// ../../../scripts/qa-records.js (to seed the watchlist) — its own fake fetch and fixtures
// (copied from bug-report.test.js, not imported), so a later edit to the unit test can never
// move an expectation.
//
// Run (check mode, the default):  node skills/bug-report-azure/scripts/bug-report.golden.test.js
// Record missing expectations:    GOLDEN_RECORD=1 node skills/bug-report-azure/scripts/bug-report.golden.test.js
//   Record mode writes ONLY missing files and never overwrites one. In check mode a missing
//   expected file is a FAIL, never a skip; so is an expected file with no case.
//
// Determinism: the clock is frozen (a Date subclass), `now` is injected, the watchlist is
// seeded with an injected clock and id suffix. Normalization is limited to three
// substitutions, nothing else:
//   (1) the case's temp project dir inside any string value -> "<CWD>";
//   (2) the value under any key named "builtAt" -> "<BUILT_AT>";
//   (3) the value under any key named "approvalId" -> "<APPROVAL_ID>": it is a digest over
//       the plan payload, which holds absolute evidence paths under the temp dir, so it
//       differs per machine. The digest's integrity is still exercised: every execute case
//       runs validateArtifact on the artifact, and the bytes of the artifact are pinned.
// preparedAt / startedAt come from the injected `now` and are NOT normalized.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FIXED_NOW = Date.parse('2026-10-01T12:00:00.000Z');
const RealDate = Date;
global.Date = class FrozenDate extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(FIXED_NOW); }
  static now() { return FIXED_NOW; }
};

const { run } = require('./bug-report.js');
const qaRecords = require('../../../scripts/qa-records.js');

const GOLDEN_DIR = path.join(__dirname, 'golden');
const RECORD = process.env.GOLDEN_RECORD === '1';
const PREPARED_AT = '2026-09-08T12:00:00.000Z';
const EXECUTED_AT = '2026-09-08T12:01:00.000Z';

let passed = 0; const failures = []; const recorded = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}
const SENTINEL_PAT = 'SENTINEL-PAT-golden-bug-report-00112233445566';

// ── fixtures (copied from bug-report.test.js) ────────────────────────────────
function png(width = 1280, height = 720) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); ihdr.write('IHDR', 4);
  ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; ihdr[17] = 6;
  const idatLen = 16_384;
  const idat = Buffer.alloc(12 + idatLen);
  idat.writeUInt32BE(idatLen, 0); idat.write('IDAT', 4);
  for (let i = 0; i < idatLen; i++) idat[8 + i] = (i * 37) % 251;
  const iend = Buffer.alloc(12); iend.writeUInt32BE(0, 0); iend.write('IEND', 4);
  return Buffer.concat([signature, ihdr, idat, iend]);
}

const BUG_FIELDS = {
  value: [
    { referenceName: 'System.Title', alwaysRequired: true },
    { referenceName: 'System.AreaPath' }, { referenceName: 'System.IterationPath' },
    { referenceName: 'System.AssignedTo', alwaysRequired: true },
    { referenceName: 'Microsoft.VSTS.Common.Severity', alwaysRequired: true, allowedValues: ['1 - Critical', '2 - High', '3 - Medium', '4 - Low'] },
    { referenceName: 'Microsoft.VSTS.Common.Priority', alwaysRequired: true, allowedValues: ['1', '2', '3', '4'] },
    { referenceName: 'Microsoft.VSTS.Common.ValueArea', allowedValues: ['Business', 'Architectural'] },
    { referenceName: 'Custom.Environment', allowedValues: ['QA', 'UAT', 'Prod'] },
    { referenceName: 'Custom.BugCategory', allowedValues: ['Functional', 'UI', 'Data'] },
    { referenceName: 'Microsoft.VSTS.TCM.ReproSteps', alwaysRequired: true },
    { referenceName: 'Custom.RequiredFoo', alwaysRequired: true },
  ],
};
const TEST_CASE_FIELDS = { value: [{ referenceName: 'System.Title', alwaysRequired: true }, { referenceName: 'System.AreaPath' }] };
const PARENT = {
  id: 321,
  fields: {
    'System.WorkItemType': 'User Story', 'System.Title': 'Checkout story', 'System.State': 'Active',
    'System.AreaPath': 'Sample Project\\Checkout', 'System.IterationPath': 'Sample Project\\Sprint 9',
  },
  _links: { html: { href: 'https://example.test/workitems/321' } },
};
const TEMPLATE = {
  id: 99,
  fields: {
    'System.WorkItemType': 'Bug', 'System.Title': 'Team bug template', 'System.State': 'New',
    'Custom.Environment': 'UAT', 'Custom.BugCategory': 'Functional',
    'Microsoft.VSTS.Common.ValueArea': 'Business',
  },
};
const TEST_CASE = {
  id: 77,
  fields: { 'System.WorkItemType': 'Test Case', 'System.Title': 'Pay by card', 'System.State': 'Ready' },
};
const SUITES = { value: [{ id: 4, name: 'Regression', suiteType: 'staticTestSuite' }] };
const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';
const childRelation = (id, rel = CHILD_LINK) => ({ rel, url: `https://example.test/_apis/wit/workItems/${id}` });
const parentWithRelations = (relations) => ({ ...PARENT, relations });
function childWorkItem(id, type, title, state, repro, url) {
  return {
    id,
    fields: {
      'System.WorkItemType': type, 'System.Title': title, 'System.State': state,
      ...(repro ? { 'Microsoft.VSTS.TCM.ReproSteps': repro } : {}),
    },
    ...(url ? { _links: { html: { href: url } } } : {}),
  };
}
function projectedChildWorkItem(item) {
  const wi = childWorkItem(item.id, item.type || 'Bug', item.title, item.state || 'Active', item.reproductionSummary, item.url);
  wi.fields['System.Id'] = item.id;
  return wi;
}
function batchRoute(items, overrides = {}) {
  const byId = new Map(items.map((item) => [item.id, item]));
  return {
    method: 'POST', match: '/wit/workitemsbatch',
    respond: (call) => {
      const body = JSON.parse(call.body);
      let value = body.ids.filter((id) => byId.has(id)).map((id) => projectedChildWorkItem(byId.get(id)));
      if (overrides.omitId) value = value.filter((item) => item.id !== overrides.omitId);
      return { json: { count: value.length, value } };
    },
  };
}
function parentBugRoutes(items, overrides = {}) {
  return [
    { match: '/wit/workitems/321', json: parentWithRelations(items.map((item) => childRelation(item.id))) },
    batchRoute(items, overrides),
    ...items.map((item) => ({
      match: `/wit/workitems/${item.id}`,
      json: childWorkItem(item.id, item.type || 'Bug', item.title, item.state || 'Active', item.reproductionSummary, item.url),
    })),
  ];
}
function projectBug(id, title, parent, repro) {
  return { id, fields: {
    'System.Id': id, 'System.WorkItemType': 'Bug', 'System.Title': title, 'System.State': 'Active',
    'System.Parent': parent, 'System.ChangedDate': '2026-09-30T08:00:00.000Z',
    ...(repro ? { 'Microsoft.VSTS.TCM.ReproSteps': repro } : {}),
  } };
}
function projectBugRoutes(board, { wiqlStatus, wiqlMessage } = {}) {
  return [
    {
      method: 'POST', match: '/wit/wiql', bodyMatch: 'System.ChangedDate',
      respond: () => (wiqlStatus
        ? { status: wiqlStatus, text: JSON.stringify({ message: wiqlMessage || 'WIQL service unavailable' }) }
        : { json: { workItems: [...board.keys()].map((id) => ({ id })) } }),
    },
    {
      method: 'POST', match: '/wit/workitemsbatch',
      respond: (call) => {
        const value = JSON.parse(call.body).ids.filter((id) => board.has(id)).map((id) => board.get(id));
        return { json: { count: value.length, value } };
      },
    },
  ];
}
function baseRoutes() {
  return [
    { match: '/wit/workitems/99', json: TEMPLATE },
    { match: '/wit/workitems/321', json: PARENT },
    { match: '/wit/workitems/77', json: TEST_CASE },
    { match: '/workitemtypes/Bug/fields', json: BUG_FIELDS },
    { match: '/workitemtypes/Test%20Case/fields', json: TEST_CASE_FIELDS },
    { method: 'POST', match: '/wit/workitemsbatch', status: 405, text: JSON.stringify({ message: 'workitemsbatch endpoint unavailable' }) },
    { method: 'POST', match: '/wiql', json: { workItems: [] } },
    { method: 'POST', match: 'validateOnly=true', json: {} },
    { match: '/testplan/Plans/3/suites', json: SUITES },
    { match: '/testplan/Plans/3/Suites/4/TestPoint?testCaseId=77', json: { value: [{ id: 900 }] } },
    { method: 'POST', match: '/wit/attachments', json: { id: 'att-1', url: 'https://example.test/_apis/wit/attachments/att-1' } },
    { method: 'POST', match: '/workitems/$Bug', json: { id: 4711 } },
    { method: 'PATCH', match: '/workitems/4711', json: { id: 4711, rev: 2 } },
    { method: 'POST', match: '/test/runs?', json: { id: 88, url: 'https://example.test/_apis/test/runs/88' } },
    { match: '/test/Runs/88/results', json: { value: [{ id: 100000 }] } },
    { method: 'PATCH', match: '/test/Runs/88/results', json: {} },
    { method: 'PATCH', match: '/test/runs/88?', json: { id: 88, state: 'Completed' } },
    { method: 'PATCH', match: '/workitems/77', json: { id: 77 } },
    { method: 'POST', match: '/workitems/$Test%20Case', json: { id: 505 } },
  ];
}

// Route: { method='GET', match, bodyMatch?, status?, json?, text?, respond?: (call, n) => response }.
// Unmatched requests answer 200 '{}'. Every request is recorded (method, url, body).
function fakeFetch(extra = []) {
  const routes = [...extra, ...baseRoutes()];
  const calls = []; const hits = new Map();
  const fn = async (url, opts = {}) => {
    const call = { method: opts.method || 'GET', url: String(url), body: opts.body === undefined ? null : opts.body };
    calls.push(call);
    for (const r of routes) {
      if ((r.method || 'GET') !== call.method) continue;
      if (!call.url.includes(r.match)) continue;
      if (r.bodyMatch && !(typeof call.body === 'string' && call.body.includes(r.bodyMatch))) continue;
      const n = (hits.get(r) || 0) + 1; hits.set(r, n);
      const resp = r.respond ? r.respond(call, n) : r;
      const status = resp.status || 200;
      const text = resp.text !== undefined ? resp.text : JSON.stringify(resp.json ?? {});
      return { ok: status < 300, status, text: async () => text };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

// ── normalization ────────────────────────────────────────────────────────────
function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function normalizer(dir) {
  const re = new RegExp(escRe(dir) + '([^\\s"\']*)', 'g');
  const str = (s) => s.replace(re, (_, rest) => '<CWD>' + rest.split(path.sep).join('/'));
  const walk = (v) => {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, val] of Object.entries(v)) {
        o[k] = k === 'builtAt' ? '<BUILT_AT>' : (k === 'approvalId' ? '<APPROVAL_ID>' : walk(val));
      }
      return o;
    }
    return v;
  };
  return walk;
}
// A request body: text as is, binary as its length and digest (the bytes themselves are huge).
function bodyOf(body) {
  if (body === null || typeof body === 'string') return body;
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return { binary: true, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// ── case harness ─────────────────────────────────────────────────────────────
// The watchlist cases name their own paths: the default ones live in one constant and the
// pin in project_config.test.js keeps them out of every other file, goldens included.
const WATCH = { pendingQuestions: 'watch/questions.md', pendingRechecks: 'watch/rechecks.md', envIssues: 'watch/env.md', deferredConditions: 'watch/deferred.md' };

function makeProject(azure = {}, top = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-bug-golden-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify({
    azure: {
      org: 'exampleorg', project: 'Sample Project', assignee: 'qa.engineer@example.com',
      environment: 'QA', bugTemplateId: 99, testPlanId: 3, bugCacheDays: 0, ...azure,
    },
    ...top,
  }));
  fs.writeFileSync(path.join(dir, '.env'), `AZURE_PAT=${SENTINEL_PAT}\n`);
  fs.writeFileSync(path.join(dir, 'evidence.png'), png());
  return dir;
}

function baseIntent(dir, testCase = { action: 'skip' }, overrides = {}) {
  return {
    title: 'Payment fails at checkout',
    summary: 'Clicking Pay shows an error page',
    steps: ['Open checkout', 'Enter valid card details', 'Click Pay'],
    expected: 'The order confirmation is shown',
    actual: 'An HTTP 500 page is shown',
    severity: '1 - Critical', priority: 1,
    classificationReason: 'The core checkout flow is blocked with no workaround.',
    parentStoryId: 321,
    evidence: { attach: [path.join(dir, 'evidence.png')], reject: [] },
    testCase,
    ...overrides,
  };
}

async function runCase(c) {
  const dir = makeProject(c.azure, c.top);
  const fetch = fakeFetch(typeof c.routes === 'function' ? c.routes(dir) : (c.routes || []));
  const norm = normalizer(dir);
  const steps = [];
  const planSeen = new Map();
  let served = 0;
  const h = {
    dir, fetch,
    path: (name) => path.join(dir, name),
    writeJson: (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value)),
    intent: (name, testCase, overrides) => h.writeJson(name, baseIntent(dir, testCase, overrides)),
    async step(argv, { now = () => PREPARED_AT } = {}) {
      const real = argv.map((a) => a.replace('{DIR}', dir));
      const result = await run(real, { cwd: dir, fetch, now });
      const raw = JSON.stringify(result.out);
      assert.ok(!raw.includes(SENTINEL_PAT), 'the sentinel credential leaked into the output');
      const artifacts = {};
      for (const name of fs.readdirSync(dir).filter((n) => /^plan.*\.json$/.test(n)).sort()) {
        const text = fs.readFileSync(path.join(dir, name), 'utf8');
        if (planSeen.get(name) !== text) { planSeen.set(name, text); artifacts[name] = norm(JSON.parse(text)); }
      }
      const requests = fetch.calls.slice(served).map((r) => ({ method: r.method, url: r.url, body: bodyOf(r.body) }));
      served = fetch.calls.length;
      steps.push({
        argv, code: result.code, out: norm(result.out), requests,
        ...(Object.keys(artifacts).length ? { artifacts } : {}),
      });
      return result;
    },
    // context --intent, then prepare with its review id: the normal two-step.
    async review(intentName, extra = []) {
      return h.step(['context', '--intent', `{DIR}/${intentName}`, ...extra]);
    },
    async prepare(intentName, review, planName = 'plan.json', extra = []) {
      return h.step([
        'prepare', '--intent', `{DIR}/${intentName}`,
        '--duplicate-review', review.out.duplicateReview.reviewId, '--plan', `{DIR}/${planName}`, ...extra,
      ]);
    },
    async executePlan(prepared, planName = 'plan.json', opts) {
      assert.strictEqual(prepared.out.planFile, path.join(dir, planName), 'prepare returns the requested plan path');
      return h.step(['execute', '--plan', `{DIR}/${planName}`], opts);
    },
  };
  await c.script(h);
  return { steps };
}

// Prepare helper shared by the execute cases.
async function planned(h, testCase, overrides, planName = 'plan.json') {
  h.intent('intent.json', testCase, overrides);
  const reviewed = await h.review('intent.json');
  assert.strictEqual(reviewed.code, 0, JSON.stringify(reviewed.out));
  const prepared = await h.prepare('intent.json', reviewed, planName);
  assert.strictEqual(prepared.code, 0, JSON.stringify(prepared.out));
  return prepared;
}

const FAIL_EXISTING = { action: 'fail-existing', testCaseId: 77 };
const CREATE_NEW = { action: 'create-new', suiteId: 4, title: 'Checkout card failure' };
const MANY = (base, n, title) => Array.from({ length: n }, (_, i) => ({
  id: base + i, title: `${title} ${i + 1}`, state: i % 3 === 0 ? 'Closed' : 'Active',
  reproductionSummary: `<div>Checkout reproduction marker ${i + 1}.</div>`,
}));

const CASES = [
  // ════ context ══════════════════════════════════════════════════════════════
  { id: 'B01', azure: { bugTemplateId: undefined }, script: (h) => h.step(['context']) },
  { id: 'B02', script: (h) => h.step(['context', '--parent', '321', '--emit-intent']) },
  { id: 'B03', routes: [{ match: '/wit/workitems/321', json: { ...PARENT, fields: { ...PARENT.fields, 'System.WorkItemType': 'Task' } } }],
    script: (h) => h.step(['context', '--parent', '321']) },
  { id: 'B04', routes: [{ match: '/wit/workitems/321', status: 404, text: JSON.stringify({ message: 'TF401232: Work item 321 does not exist' }) }],
    script: (h) => h.step(['context', '--parent', '321']) },
  { id: 'B05', script: (h) => h.step(['context', '--parent', '321']) },
  { id: 'B06', routes: [{ match: '/wit/workitems/99', json: { ...TEMPLATE, fields: { ...TEMPLATE.fields, 'System.WorkItemType': 'Task' } } }],
    script: (h) => h.step(['context', '--parent', '321']) },
  { id: 'B07', routes: (() => {
    const items = [{ id: 9301, title: 'First candidate', state: 'Active' }, { id: 9302, title: 'Omitted candidate', state: 'Closed' }];
    return parentBugRoutes(items, { omitId: 9302 });
  })(), script: async (h) => { h.intent('intent.json'); await h.review('intent.json'); } },
  { id: 'B08', azure: { bugCacheDays: 365 },
    routes: projectBugRoutes(new Map(), { wiqlStatus: 400, wiqlMessage: 'VS402337: The number of work items returned exceeds the size limit of 20000.' }),
    script: async (h) => { h.intent('intent.json'); await h.review('intent.json'); } },
  { id: 'B09', top: { qaRecords: WATCH }, script: async (h) => {
    fs.mkdirSync(path.join(h.dir, 'watch', 'questions.md'), { recursive: true });
    h.intent('intent.json');
    await h.review('intent.json');
  } },
  { id: 'B10', azure: { bugCacheDays: 365 }, top: { qaRecords: WATCH },
    routes: (() => {
      const board = new Map([
        [9001, projectBug(9001, 'Payment fails at checkout with HTTP 500', 555, 'Click Pay; an HTTP 500 page is shown')],
        [9002, projectBug(9002, 'Logout button misaligned on mobile', 556)],
      ]);
      const parent = parentBugRoutes([{ id: 611, title: 'Checkout header overlaps the logo', state: 'Active' }]);
      const [wiql] = projectBugRoutes(board);
      // One batch route serves the parent's child (projected) and the mirror's Bugs.
      const batch = { method: 'POST', match: '/wit/workitemsbatch', respond: (call) => {
        const value = JSON.parse(call.body).ids.map((id) => (board.has(id) ? board.get(id) : projectedChildWorkItem({ id, title: 'Checkout header overlaps the logo', state: 'Active' })));
        return { json: { count: value.length, value } };
      } };
      return [wiql, batch, ...parent.filter((r) => r.match !== '/wit/workitemsbatch')];
    })(),
    script: async (h) => {
      const clock = { now: () => new Date(FIXED_NOW), randomHex: () => 'a1b2' };
      const parked = await qaRecords.run(['append', '--kind', 'pendingRechecks', '--ref', '321',
        '--text', 'Re-check checkout: clicking Pay showed an HTTP 500 error page; fix deployed to QA'], { cwd: h.dir, ...clock });
      assert.strictEqual(parked.code, 0, JSON.stringify(parked.out));
      await qaRecords.run(['append', '--kind', 'envIssues', '--text', 'Staging SMTP relay rejects outbound mail'], { cwd: h.dir, ...clock, randomHex: () => 'c3d4' });
      h.intent('intent.json');
      await h.review('intent.json');
    } },
  { id: 'B11', routes: parentBugRoutes(MANY(8400, 30, 'Candidate')),
    script: async (h) => { h.intent('intent.json'); await h.review('intent.json', ['--duplicate-view', 'all']); } },
  { id: 'B12', script: async (h) => {
    h.intent('intent.json', { action: 'skip' }, { title: null, steps: [] });
    await h.step(['context', '--intent', '{DIR}/intent.json', '--emit-intent']);
  } },
  { id: 'B13', script: async (h) => { h.intent('intent.json'); await h.step(['context', '--parent', '999', '--intent', '{DIR}/intent.json']); } },
  { id: 'B14', azure: { bugCacheDays: 365 },
    routes: projectBugRoutes(new Map([[9001, projectBug(9001, 'Payment fails at checkout with HTTP 500', 555)]])),
    script: async (h) => { h.intent('intent.json'); await h.review('intent.json'); await h.review('intent.json', ['--refresh-bugs']); } },
  { id: 'B15', azure: { bugCacheDays: 0 },
    routes: projectBugRoutes(new Map([[9001, projectBug(9001, 'Payment fails at checkout with HTTP 500', 555)]])),
    script: async (h) => { h.intent('intent.json'); await h.review('intent.json'); } },

  // ════ prepare ══════════════════════════════════════════════════════════════
  { id: 'B16', script: async (h) => { h.intent('intent.json'); await h.step(['prepare', '--intent', '{DIR}/intent.json', '--plan', '{DIR}/plan.json']); } },
  { id: 'B17', script: async (h) => {
    h.intent('intent.json');
    const reviewed = await h.review('intent.json');
    h.intent('intent.json', { action: 'skip' }, { actual: 'The payment API now returns HTTP 503 instead of HTTP 500.' });
    await h.prepare('intent.json', reviewed);
  } },
  { id: 'B18', script: async (h) => {
    h.intent('intent.json', { action: 'skip' }, { title: null });
    await h.step(['prepare', '--intent', '{DIR}/intent.json', '--duplicate-review', 'none', '--plan', '{DIR}/plan.json']);
  } },
  { id: 'B19', script: async (h) => {
    h.intent('intent.json', { action: 'skip' }, { evidence: { attach: [path.join(h.dir, 'missing.png')], reject: [], allowInvalid: true } });
    const reviewed = await h.review('intent.json');
    await h.prepare('intent.json', reviewed);
  } },
  { id: 'B20', script: async (h) => {
    fs.writeFileSync(path.join(h.dir, 'bad.png'), 'this is not an image');
    h.intent('intent.json', { action: 'skip' }, { evidence: { attach: [path.join(h.dir, 'bad.png')], reject: [] } });
    const reviewed = await h.review('intent.json');
    await h.prepare('intent.json', reviewed);
  } },
  { id: 'B21', script: async (h) => {
    h.intent('intent.json', { action: 'skip' }, { severity: '9 - Nonsense' });
    const reviewed = await h.review('intent.json');
    await h.prepare('intent.json', reviewed);
  } },
  { id: 'B22',
    routes: [
      { method: 'POST', match: 'validateOnly=true', status: 400, text: JSON.stringify({ message: 'The field Environment has an invalid value QA' }) },
      { match: '/workitemtypes/Bug/fields', respond: (call, n) => (n === 1
        ? { json: BUG_FIELDS }
        : { json: { value: [{ referenceName: 'Custom.Environment', allowedValues: ['QA-2', 'UAT-2'] }] } }) },
    ],
    script: async (h) => { h.intent('intent.json'); const r = await h.review('intent.json'); await h.prepare('intent.json', r); } },
  { id: 'B23',
    routes: [
      { method: 'POST', match: '/wiql', json: { workItems: [{ id: 700 }] } },
      { match: '/wit/workitems/700', json: childWorkItem(700, 'Bug', 'Payment fails at checkout', 'Active', '<div>Card submit returns 500 for a valid Visa.</div>') },
    ],
    script: async (h) => { h.intent('intent.json'); const r = await h.review('intent.json'); await h.prepare('intent.json', r); } },
  { id: 'B24', script: async (h) => { await planned(h, FAIL_EXISTING); } },
  { id: 'B25', script: async (h) => {
    h.intent('intent.json', { action: 'create-new', suiteId: 999, title: 'New TC' });
    const r = await h.review('intent.json');
    await h.prepare('intent.json', r);
  } },
  { id: 'B26', script: async (h) => { await planned(h, { action: 'skip' }); } },
  { id: 'B27', script: async (h) => {
    h.intent('intent.json');
    const r = await h.review('intent.json');
    await h.prepare('intent.json', r);
    await h.prepare('intent.json', r);
  } },

  // ════ execute ══════════════════════════════════════════════════════════════
  { id: 'B28', script: async (h) => { const p = await planned(h, { action: 'skip' }); await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT }); } },
  { id: 'B29', script: async (h) => { const p = await planned(h, FAIL_EXISTING); await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT }); } },
  { id: 'B30',
    routes: [{ method: 'POST', match: '/workitems/$Bug', respond: (call) => (call.url.includes('validateOnly=true')
      ? { json: {} } : { status: 500, text: JSON.stringify({ message: 'create denied' }) }) }],
    script: async (h) => { const p = await planned(h, FAIL_EXISTING); await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT }); } },
  { id: 'B31',
    routes: [{ method: 'PATCH', match: '/workitems/4711', bodyMatch: 'Hierarchy-Reverse', status: 403, text: JSON.stringify({ message: 'parent link denied' }) }],
    script: async (h) => { const p = await planned(h, FAIL_EXISTING); await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT }); } },
  { id: 'B32',
    routes: [{ method: 'PATCH', match: '/test/Runs/88/results', status: 500, text: JSON.stringify({ message: 'result update denied' }) }],
    script: async (h) => { const p = await planned(h, FAIL_EXISTING); await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT }); } },
  { id: 'B33', script: async (h) => {
    const p = await planned(h, { action: 'skip' });
    process.env.AGENTEX_CI = '1';
    try { await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT }); } finally { delete process.env.AGENTEX_CI; }
  } },
  { id: 'B34', script: async (h) => {
    const p = await planned(h, { action: 'skip' });
    await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT });
    await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT });
  } },
  { id: 'B35', script: async (h) => {
    const p = await planned(h, { action: 'skip' });
    fs.appendFileSync(path.join(h.dir, 'evidence.png'), Buffer.from([1]));
    await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT });
  } },
  { id: 'B36', script: async (h) => {
    const p = await planned(h, { action: 'skip' });
    const file = path.join(h.dir, 'config', 'project.json');
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    cfg.azure.project = 'Another Project';
    fs.writeFileSync(file, JSON.stringify(cfg));
    await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT });
  } },
  { id: 'B37', script: async (h) => {
    const p = await planned(h, { action: 'skip' });
    const artifact = JSON.parse(fs.readFileSync(p.out.planFile, 'utf8'));
    artifact.bugSpec.title = 'silently changed after approval';
    fs.writeFileSync(p.out.planFile, JSON.stringify(artifact));
    await h.executePlan(p, 'plan.json', { now: () => EXECUTED_AT });
  } },
  { id: 'B38', script: (h) => h.step(['bogus']) },
];

(async () => {
  assert.strictEqual(CASES.length, 38, 'the golden suite is 38 cases');
  const ids = new Set();
  for (const c of CASES) {
    await test(`ado/${c.id}`, async () => {
      assert.ok(!ids.has(c.id), `duplicate case id ${c.id}`);
      ids.add(c.id);
      const file = path.join(GOLDEN_DIR, 'ado', `${c.id}.json`);
      const actual = await runCase(c);
      if (!fs.existsSync(file)) {
        if (!RECORD) throw new Error(`no expected file ${path.relative(__dirname, file)} — a missing golden is a FAIL (record with GOLDEN_RECORD=1)`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(actual, null, 2) + '\n', { flag: 'wx' }); // never overwrites
        recorded.push(c.id);
        return;
      }
      const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.strictEqual(actual.steps.length, expected.steps.length, `step count ${actual.steps.length} !== recorded ${expected.steps.length}`);
      actual.steps.forEach((step, i) => {
        const want = expected.steps[i];
        assert.deepStrictEqual(step.argv, want.argv, `step ${i + 1}: argv differs from the recorded case`);
        assert.strictEqual(step.code, want.code, `step ${i + 1}: exit code ${step.code} !== recorded ${want.code}`);
        const a = JSON.stringify(step.out); const e = JSON.stringify(want.out);
        if (a !== e) {
          let k = 0; while (k < a.length && a[k] === e[k]) k++;
          throw new Error(`step ${i + 1}: out differs at char ${k}:\n    actual  …${a.slice(Math.max(0, k - 80), k + 120)}\n    expected…${e.slice(Math.max(0, k - 80), k + 120)}`);
        }
        assert.deepStrictEqual(step.requests, want.requests, `step ${i + 1}: request sequence differs`);
        assert.deepStrictEqual(step.artifacts || null, want.artifacts || null, `step ${i + 1}: plan artifact differs`);
      });
    });
  }

  await test('every golden file belongs to a case (no orphan expectations)', async () => {
    const d = path.join(GOLDEN_DIR, 'ado');
    if (!fs.existsSync(d)) return;
    for (const name of fs.readdirSync(d)) {
      assert.ok(ids.has(name.replace(/\.json$/, '')), `orphan golden file ado/${name}`);
    }
  });

  if (recorded.length) console.log(`\nrecorded ${recorded.length} new expectation file(s): ${recorded.join(', ')}`);
  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed (${CASES.length} golden cases)` : `\n${passed} passed (${CASES.length} golden cases)`);
  process.exitCode = failures.length ? 1 : 0;
})();
