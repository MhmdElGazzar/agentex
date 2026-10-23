'use strict';
// Unit tests for the Jira Cloud REST v3 adapter. Run: node scripts/lib/tracker/adapters/jira.test.js
// Fully offline: fetch is INJECTED (never monkey-patched) — a scripted fake with
// call recording. No network, no Jira site, no CLI anywhere.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAdapter, TrackerError, jqlQuote, CRED_ENV_NAMES } = require('./jira.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const SENTINEL_TOKEN = 'SENTINEL-JIRA-TOKEN-a1b2c3d4e5f60718293a4b5c'; // ggignore — synthetic test sentinel, not a credential
const SENTINEL_EMAIL = 'sentinel.qa@example.com';
const SENTINEL_B64 = Buffer.from(`${SENTINEL_EMAIL}:${SENTINEL_TOKEN}`).toString('base64');

// The tests own the credential environment — real values must not leak in.
for (const n of ['JIRA_EMAIL', 'JIRA_API_TOKEN', 'AGENTEX_CI']) delete process.env[n];

// Throwaway consumer project with a jira block + sentinel credentials in .env.
function proj({ site = 'example', project = 'PROJ', envLines, jiraExtra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-jira-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'project.json'),
    JSON.stringify({ jira: { site, project, ...jiraExtra } }));
  fs.writeFileSync(path.join(dir, '.env'),
    envLines !== undefined ? envLines : `JIRA_EMAIL=${SENTINEL_EMAIL}\nJIRA_API_TOKEN=${SENTINEL_TOKEN}\n`);
  return dir;
}

// Scripted fake fetch: matches [method + url substring (+ body substring)], records every call.
function fakeFetch(routes = []) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body });
    for (const r of routes) {
      if ((r.method || 'GET') !== (opts.method || 'GET')) continue;
      if (!String(url).includes(r.match)) continue;
      if (r.bodyMatch && !(typeof opts.body === 'string' && opts.body.includes(r.bodyMatch))) continue;
      const status = r.status || 200;
      const json = typeof r.json === 'function' ? r.json(calls[calls.length - 1]) : r.json;
      const text = r.text !== undefined ? r.text : JSON.stringify(json !== undefined ? json : {});
      return { ok: status >= 200 && status < 300, status, text: async () => text };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

const BASE = 'https://example.atlassian.net';

// createmeta fixtures: issue types + per-type field screens.
const ISSUE_TYPES = {
  issueTypes: [
    { id: '10001', name: 'Story', subtask: false },
    { id: '10002', name: 'Sub-task', subtask: true },
    { id: '10003', name: 'Bug', subtask: false },
  ],
};
const SUBTASK_FIELDS = {
  startAt: 0, maxResults: 50, total: 3,
  fields: [
    { fieldId: 'summary', name: 'Summary', required: true },
    { fieldId: 'timetracking', name: 'Time tracking', required: false },
    { fieldId: 'priority', name: 'Priority', required: false, allowedValues: [{ name: 'High' }, { name: 'Low' }] },
  ],
};

(async () => {
  // ── config resolution & site normalization ─────────────────────────────────
  await test('a bare site name is normalized to https://<name>.atlassian.net', async () => {
    const f = fakeFetch([]);
    await createAdapter({ cwd: proj(), fetch: f }).getWorkItem('PROJ-1');
    assert.ok(f.calls[0].url.startsWith(`${BASE}/rest/api/3/issue/PROJ-1?`), f.calls[0].url);
  });

  await test('a full site URL is used as-is (trailing slash stripped)', async () => {
    const f = fakeFetch([]);
    await createAdapter({ cwd: proj({ site: 'https://jira.example.com/' }), fetch: f }).getWorkItem('PROJ-1');
    assert.ok(f.calls[0].url.startsWith('https://jira.example.com/rest/api/3/issue/PROJ-1?'), f.calls[0].url);
  });

  await test('missing jira.site / jira.project: exit-2 error naming the keys (invariant 10), no .env fallback', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-jira-'));
    fs.mkdirSync(path.join(dir, 'config'));
    fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify({ jira: { site: 'x' } }));
    // Decoy .env lines must NOT back non-secrets (secrets-only convention).
    fs.writeFileSync(path.join(dir, '.env'), 'JIRA_PROJECT=DECOY\n');
    assert.throws(() => createAdapter({ cwd: dir, fetch: fakeFetch([]) }), (e) => {
      assert.strictEqual(e.exitCode, 2);
      assert.match(e.message, /jira\.project/);
      assert.match(e.message, /config\/project\.json/);
      assert.ok(!e.message.includes('DECOY'));
      return true;
    });
  });

  // ── credentials: Authorization header ONLY ─────────────────────────────────
  await test('auth header is Basic base64(email:token) — resolved lazily from .env', async () => {
    const f = fakeFetch([]);
    await createAdapter({ cwd: proj(), fetch: f }).getWorkItem('PROJ-1');
    assert.strictEqual(f.calls[0].headers.Authorization, `Basic ${SENTINEL_B64}`);
  });

  await test('missing credentials: exit-2 error naming BOTH env names and .env/the wizard', async () => {
    for (const envLines of ['', `JIRA_EMAIL=${SENTINEL_EMAIL}\n`, `JIRA_API_TOKEN=${SENTINEL_TOKEN}\n`]) {
      const a = createAdapter({ cwd: proj({ envLines }), fetch: fakeFetch([]) });
      await assert.rejects(() => a.getWorkItem('PROJ-1'), (e) => {
        assert.strictEqual(e.exitCode, 2);
        for (const n of ['JIRA_EMAIL', 'JIRA_API_TOKEN']) assert.ok(e.message.includes(n), n);
        assert.match(e.message, /\.env/);
        assert.match(e.message, /wizard|init-test/i);
        assert.ok(!e.message.includes(SENTINEL_TOKEN));
        return true;
      });
    }
    assert.deepStrictEqual(CRED_ENV_NAMES, ['JIRA_EMAIL', 'JIRA_API_TOKEN']);
  });

  await test('401 carries credentialHint with env-var NAMES only — never a value or the email', async () => {
    const f = fakeFetch([{ match: '/rest/api/3/issue/PROJ-1', status: 401, text: '' }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await assert.rejects(() => a.getWorkItem('PROJ-1'), (e) => {
      assert.ok(e instanceof TrackerError);
      assert.deepStrictEqual(e.credentialHint.tried, ['JIRA_API_TOKEN']);
      assert.strictEqual(e.credentialHint.resolved, 'JIRA_API_TOKEN');
      assert.strictEqual(e.credentialHint.emailVar, 'JIRA_EMAIL');
      const s = JSON.stringify(e.credentialHint);
      assert.ok(!s.includes(SENTINEL_TOKEN) && !s.includes(SENTINEL_EMAIL), 'names only, never values');
      return true;
    });
  });

  await test('a 404 under REJECTED credentials (Jira falls back to anonymous) surfaces as a credentials error, not "not found"', async () => {
    const f = fakeFetch([
      { match: '/rest/api/3/myself', status: 401, text: '' },
      { match: '/rest/api/3/issue/PROJ-1', status: 404, text: JSON.stringify({ errorMessages: ['Issue does not exist or you do not have permission to see it.'] }) },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await assert.rejects(() => a.getWorkItem('PROJ-1'), (e) => {
      assert.ok(e instanceof TrackerError);
      assert.strictEqual(e.status, 401, 'the real cause, not the anonymous 404');
      assert.match(e.message, /JIRA_EMAIL/);
      assert.match(e.message, /JIRA_API_TOKEN/);
      assert.match(e.message, /same Atlassian account/i);
      assert.strictEqual(e.credentialHint.emailVar, 'JIRA_EMAIL');
      const s = JSON.stringify({ m: e.message, h: e.credentialHint });
      assert.ok(!s.includes(SENTINEL_TOKEN) && !s.includes(SENTINEL_EMAIL), 'names only, never values');
      return true;
    });
    // the probe runs once per adapter — a second 404 does not re-probe
    await assert.rejects(() => a.getWorkItem('PROJ-1'));
    assert.strictEqual(f.calls.filter((c) => c.url.includes('/myself')).length, 1);
  });

  await test('a 404 under ACCEPTED credentials stays a plain 404 (the item really is missing or hidden)', async () => {
    const f = fakeFetch([
      { match: '/rest/api/3/myself', json: { accountId: 'abc' } },
      { match: '/rest/api/3/issue/PROJ-1', status: 404, text: JSON.stringify({ errorMessages: ['gone'] }) },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await assert.rejects(() => a.getWorkItem('PROJ-1'), (e) => {
      assert.strictEqual(e.status, 404);
      assert.strictEqual(e.credentialHint, undefined);
      return true;
    });
  });

  // ── reads ───────────────────────────────────────────────────────────────────
  await test('getWorkItem always requests expand=renderedFields,names (the read-path ADF answer)', async () => {
    const f = fakeFetch([{ match: '/rest/api/3/issue/PROJ-7', json: { key: 'PROJ-7', fields: {}, renderedFields: {} } }]);
    const wi = await createAdapter({ cwd: proj(), fetch: f }).getWorkItem('PROJ-7');
    assert.match(f.calls[0].url, /expand=renderedFields%2Cnames|expand=renderedFields,names/);
    assert.strictEqual(wi.key, 'PROJ-7');
  });

  await test('query POSTs /rest/api/3/search/jql with an explicit fields array — the removed legacy /search is never called', async () => {
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/search/jql', json: { issues: [{ key: 'PROJ-1', fields: { summary: 't' } }] } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const res = await a.query('project = "PROJ"', { fields: ['summary', 'status'] });
    assert.deepStrictEqual(res.issues.map((i) => i.key), ['PROJ-1']);
    const call = f.calls[0];
    assert.strictEqual(call.method, 'POST');
    const body = JSON.parse(call.body);
    assert.strictEqual(body.jql, 'project = "PROJ"');
    assert.deepStrictEqual(body.fields, ['summary', 'status']);
    assert.ok(body.maxResults >= 1);
    for (const c of f.calls) {
      assert.ok(!/\/rest\/api\/3\/search(\?|$)/.test(c.url), `legacy /search called: ${c.url}`);
    }
  });

  await test('query {limit} asks for only that many and stops after the first page that reaches it', async () => {
    let calls = 0;
    const f = fakeFetch([{
      method: 'POST', match: '/search/jql',
      json: () => { calls++; return { issues: [{ key: `PROJ-${calls}` }], nextPageToken: `tok-${calls}` }; },
    }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const res = await a.query('project = "PROJ"', { limit: 1 });
    assert.strictEqual(calls, 1, 'one page, not the 10-page walk');
    assert.strictEqual(JSON.parse(f.calls[0].body).maxResults, 1);
    assert.deepStrictEqual(res.issues.map((i) => i.key), ['PROJ-1']);
    assert.ok(!res.truncated);
  });

  await test('query paginates via nextPageToken to the 10-page hard cap; consumers never see tokens', async () => {
    let calls = 0;
    const f = fakeFetch([{
      method: 'POST', match: '/search/jql',
      json: () => { calls++; return { issues: [{ key: `PROJ-${calls}` }], nextPageToken: `tok-${calls}` }; },
    }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const res = await a.query('project = "PROJ"');
    assert.strictEqual(calls, 10, 'hard cap of 10 pages');
    assert.strictEqual(res.issues.length, 10);
    assert.strictEqual(res.truncated, true, 'the cap is visible, never silent');
    assert.ok(!('nextPageToken' in res));
    // token travels in the request body from page 2 on
    assert.ok(JSON.parse(f.calls[1].body).nextPageToken === 'tok-1');
    // a short result (no token) stops immediately
    const f2 = fakeFetch([{ method: 'POST', match: '/search/jql', json: { issues: [{ key: 'PROJ-9' }] } }]);
    const res2 = await createAdapter({ cwd: proj(), fetch: f2 }).query('x');
    assert.strictEqual(f2.calls.length, 1);
    assert.ok(!res2.truncated);
  });

  await test('jqlQuote escapes backslash then quote and always double-quotes (adapter-owned escaping)', async () => {
    assert.strictEqual(jqlQuote('plain'), '"plain"');
    assert.strictEqual(jqlQuote('with "quotes"'), '"with \\"quotes\\""');
    assert.strictEqual(jqlQuote('back\\slash'), '"back\\\\slash"');
    assert.strictEqual(jqlQuote('both \\" mixed'), '"both \\\\\\" mixed"');
    assert.strictEqual(jqlQuote('order by'), '"order by"', 'reserved words are inert inside quotes');
  });

  await test('findByTitle composes escaped JQL and filters EXACT summary equality client-side (a ~-matched near-title is NOT returned)', async () => {
    const f = fakeFetch([{
      method: 'POST', match: '/search/jql',
      json: {
        issues: [
          { key: 'PROJ-11', fields: { summary: 'Login "fails" on submit' } },
          { key: 'PROJ-12', fields: { summary: 'Login "fails" on submit sometimes' } },
        ],
      },
    }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const keys = await a.findByTitle('Bug', 'Login "fails" on submit');
    assert.deepStrictEqual(keys, ['PROJ-11'], 'exact-equality filter applied');
    const body = JSON.parse(f.calls[0].body);
    assert.ok(body.jql.includes('project = "PROJ"'), body.jql);
    assert.ok(body.jql.includes('issuetype = "Bug"'), body.jql);
    assert.ok(body.jql.includes('summary ~ "Login \\"fails\\" on submit"'), body.jql);
    assert.deepStrictEqual(body.fields, ['summary']);
  });

  // ── createmeta: listFields / listIssueTypes ─────────────────────────────────
  await test('listFields resolves type name→id via per-issuetype createmeta (deprecated monolithic route never called) and normalizes to the cache descriptor shape', async () => {
    const f = fakeFetch([
      { match: '/rest/api/3/issue/createmeta/PROJ/issuetypes/10002', json: SUBTASK_FIELDS },
      { match: '/rest/api/3/issue/createmeta/PROJ/issuetypes', json: ISSUE_TYPES },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const fields = await a.listFields('Sub-task');
    assert.deepStrictEqual(fields, [
      { referenceName: 'summary', name: 'Summary', alwaysRequired: true },
      { referenceName: 'timetracking', name: 'Time tracking', alwaysRequired: false },
      { referenceName: 'priority', name: 'Priority', alwaysRequired: false, allowedValues: ['High', 'Low'] },
    ]);
    assert.ok(f.calls.some((c) => c.url.includes('/issue/createmeta/PROJ/issuetypes?')), 'name→id resolution route');
    assert.ok(f.calls.some((c) => c.url.includes('/issue/createmeta/PROJ/issuetypes/10002')), 'per-type fields route');
    for (const c of f.calls) {
      assert.ok(!/\/rest\/api\/3\/issue\/createmeta(\?|$)/.test(c.url), `deprecated monolithic createmeta called: ${c.url}`);
    }
    // The cache builder consumes the shape unchanged (O4).
    const cache = require('../cache.js');
    const map = cache.toFieldMap(fields);
    assert.deepStrictEqual(map.priority, { allowedValues: ['High', 'Low'], required: false });
    assert.deepStrictEqual(map.summary, { required: true });
  });

  await test('listFields memoizes the issue-type list per adapter instance; unknown type fails closed listing the real types', async () => {
    const f = fakeFetch([
      { match: '/issuetypes/10002', json: SUBTASK_FIELDS },
      { match: '/issuetypes/10003', json: { fields: [{ fieldId: 'summary', name: 'Summary', required: true }] } },
      { match: '/issuetypes', json: ISSUE_TYPES },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await a.listFields('Sub-task');
    await a.listFields('Bug');
    const typeListCalls = f.calls.filter((c) => /\/issuetypes\?/.test(c.url));
    assert.strictEqual(typeListCalls.length, 1, 'issue-type list fetched once');
    await assert.rejects(() => a.listFields('Test Case'), (e) => {
      assert.ok(e instanceof TrackerError);
      assert.match(e.serverMessage, /Story/);
      assert.match(e.serverMessage, /Sub-task/);
      assert.match(e.serverMessage, /Bug/);
      return true;
    });
  });

  await test('listIssueTypes surfaces names + ids + subtask flags (feeds the Q11 artifact options)', async () => {
    const f = fakeFetch([{ match: '/issuetypes', json: ISSUE_TYPES }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    assert.deepStrictEqual(await a.listIssueTypes(), [
      { id: '10001', name: 'Story', subtask: false },
      { id: '10002', name: 'Sub-task', subtask: true },
      { id: '10003', name: 'Bug', subtask: false },
    ]);
  });

  // ── other new reads ────────────────────────────────────────────────────────
  await test('listAllFields / findUser / listLinkTypes / listBoards / listSprints hit their pinned routes', async () => {
    const f = fakeFetch([
      { match: '/rest/api/3/field', json: [{ id: 'customfield_10016', name: 'Story Points' }] },
      { match: '/rest/api/3/user/search?query=', json: [{ accountId: 'acc-1', emailAddress: 'qa@example.com' }] },
      { match: '/rest/api/3/issueLinkType', json: { issueLinkTypes: [{ id: '1', name: 'Relates' }] } },
      { match: '/rest/agile/1.0/board/42/sprint', json: { values: [{ id: 7, name: 'Sprint 7', state: 'active' }] } },
      { match: '/rest/agile/1.0/board?projectKeyOrId=', json: { values: [{ id: 42, name: 'PROJ board' }] } },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    assert.deepStrictEqual(await a.listAllFields(), [{ id: 'customfield_10016', name: 'Story Points' }]);
    assert.deepStrictEqual(await a.findUser('qa@example.com'), [{ accountId: 'acc-1', emailAddress: 'qa@example.com' }]);
    assert.deepStrictEqual(await a.listLinkTypes(), [{ id: '1', name: 'Relates' }]);
    assert.deepStrictEqual(await a.listBoards(), [{ id: 42, name: 'PROJ board' }]);
    assert.deepStrictEqual(await a.listSprints(42, { state: 'active' }), [{ id: 7, name: 'Sprint 7', state: 'active' }]);
    assert.ok(f.calls.some((c) => c.url.includes(`${BASE}/rest/agile/1.0/board?projectKeyOrId=PROJ`)));
    assert.ok(f.calls.some((c) => c.url.includes(`${BASE}/rest/agile/1.0/board/42/sprint?state=active`)));
    assert.ok(f.calls.some((c) => c.url.includes('query=qa%40example.com')));
  });

  await test('listEditFields normalizes editmeta (per-issue update validation route; never cached)', async () => {
    const f = fakeFetch([{
      match: '/rest/api/3/issue/PROJ-4/editmeta',
      json: { fields: { priority: { fieldId: 'priority', name: 'Priority', required: false, allowedValues: [{ name: 'High' }] } } },
    }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    assert.deepStrictEqual(await a.listEditFields('PROJ-4'), [
      { referenceName: 'priority', name: 'Priority', alwaysRequired: false, allowedValues: ['High'] },
    ]);
  });

  // ── writes: the json dialect ────────────────────────────────────────────────
  await test('createWorkItem sends plain-JSON fields with project/issuetype added; parent relation folds into fields.parent (atomic)', async () => {
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue', json: { id: '10101', key: 'PROJ-101' } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const r = await a.createWorkItem('Sub-task', {
      fields: { summary: '[Testing] Test Creation', labels: ['testing'] },
      relations: [{ rel: 'parent', targetId: 'PROJ-9' }],
    }, { execute: true });
    assert.deepStrictEqual(r, { id: 'PROJ-101', url: `${BASE}/browse/PROJ-101` });
    const call = f.calls[0];
    assert.ok(call.url.startsWith(`${BASE}/rest/api/3/issue?`) || call.url === `${BASE}/rest/api/3/issue`, call.url);
    assert.strictEqual(call.headers['Content-Type'], 'application/json');
    const body = JSON.parse(call.body);
    assert.deepStrictEqual(body.fields.project, { key: 'PROJ' });
    assert.deepStrictEqual(body.fields.issuetype, { name: 'Sub-task' });
    assert.deepStrictEqual(body.fields.parent, { key: 'PROJ-9' });
    assert.strictEqual(body.fields.summary, '[Testing] Test Creation');
    assert.deepStrictEqual(body.fields.labels, ['testing']);
  });

  await test('a non-parent relation at create is an explicit error naming addRelation — never silently dropped', async () => {
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([]) });
    await assert.rejects(
      () => a.createWorkItem('Bug', { fields: { summary: 't' }, relations: [{ rel: 'Relates', targetId: 'PROJ-1' }] }, { execute: true }),
      (e) => {
        assert.match(e.message, /addRelation/);
        assert.match(e.message, /Relates/);
        return true;
      });
  });

  await test('validateOnly:true throws an explicit error naming capabilities.validateOnly:false (never silently ignored)', async () => {
    const f = fakeFetch([]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await assert.rejects(
      () => a.createWorkItem('Bug', { fields: { summary: 't' } }, { validateOnly: true, execute: true }),
      (e) => /validateOnly/.test(e.message) && /false/.test(e.message));
    assert.strictEqual(f.calls.length, 0, 'nothing was sent');
  });

  await test('a plain-string description/environment is wrapped via toAdf (dialect seam); prebuilt ADF passes through', async () => {
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue', json: { key: 'PROJ-77' } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await a.createWorkItem('Bug', {
      fields: { summary: 't', description: 'line one\nline two', environment: 'QA env' },
    }, { execute: true });
    const b1 = JSON.parse(f.calls[0].body);
    assert.strictEqual(b1.fields.description.type, 'doc');
    assert.strictEqual(b1.fields.description.version, 1);
    assert.deepStrictEqual(b1.fields.description.content[0].content[1], { type: 'hardBreak' });
    assert.strictEqual(b1.fields.environment.type, 'doc');
    const prebuilt = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] };
    await a.createWorkItem('Bug', { fields: { summary: 't', description: prebuilt } }, { execute: true });
    assert.deepStrictEqual(JSON.parse(f.calls[1].body).fields.description, prebuilt);
  });

  await test('updateWorkItem PUTs {fields}; addRelations parent folds into fields.parent; other rels are the explicit error', async () => {
    const f = fakeFetch([{ method: 'PUT', match: '/rest/api/3/issue/PROJ-5', status: 204, text: '' }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const r = await a.updateWorkItem('PROJ-5', {
      fields: { summary: 'new title' },
      addRelations: [{ rel: 'parent', targetId: 'PROJ-2' }],
    }, { execute: true });
    assert.deepStrictEqual(r, { id: 'PROJ-5', url: `${BASE}/browse/PROJ-5` });
    const body = JSON.parse(f.calls[0].body);
    assert.strictEqual(body.fields.summary, 'new title');
    assert.deepStrictEqual(body.fields.parent, { key: 'PROJ-2' });
    await assert.rejects(
      () => a.updateWorkItem('PROJ-5', { addRelations: [{ rel: 'Blocks', targetId: 'PROJ-3' }] }, { execute: true }),
      /addRelation/);
  });

  await test('addRelation: parent → PUT fields.parent; other types → POST issueLink, acting item OUTWARD by default, attributes.direction overrides', async () => {
    const f = fakeFetch([
      { method: 'PUT', match: '/rest/api/3/issue/PROJ-8', status: 204, text: '' },
      { method: 'POST', match: '/rest/api/3/issueLink', status: 201, text: '' },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await a.addRelation('PROJ-8', 'parent', 'PROJ-2', { execute: true });
    assert.deepStrictEqual(JSON.parse(f.calls[0].body).fields.parent, { key: 'PROJ-2' });
    await a.addRelation('PROJ-30', 'Relates', 'PROJ-9', { execute: true });
    const link = JSON.parse(f.calls[1].body);
    assert.deepStrictEqual(link, {
      type: { name: 'Relates' },
      outwardIssue: { key: 'PROJ-30' },
      inwardIssue: { key: 'PROJ-9' },
    });
    await a.addRelation('PROJ-30', 'Blocks', 'PROJ-9', { execute: true, attributes: { direction: 'inward' } });
    const link2 = JSON.parse(f.calls[2].body);
    assert.deepStrictEqual(link2.inwardIssue, { key: 'PROJ-30' });
    assert.deepStrictEqual(link2.outwardIssue, { key: 'PROJ-9' });
  });

  // ── attachments: built-in FormData/Blob multipart ───────────────────────────
  await test('uploadAttachment POSTs built-in FormData with X-Atlassian-Token: no-check and NO manual Content-Type', async () => {
    const dir = proj();
    const png = path.join(dir, 'shot.png');
    fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue/PROJ-44/attachments', json: [{ id: '9001', filename: 'shot.png', content: `${BASE}/rest/api/3/attachment/content/9001` }] }]);
    const r = await createAdapter({ cwd: dir, fetch: f }).uploadAttachment(png, { issueId: 'PROJ-44', execute: true });
    assert.deepStrictEqual(r, { name: 'shot.png', id: '9001', url: `${BASE}/rest/api/3/attachment/content/9001` });
    const call = f.calls[0];
    assert.ok(call.url.startsWith(`${BASE}/rest/api/3/issue/PROJ-44/attachments`), call.url);
    assert.ok(call.body instanceof FormData, 'built-in FormData travels as the body');
    const file = call.body.get('file');
    assert.ok(file && typeof file.arrayBuffer === 'function', 'a Blob rides the form');
    assert.strictEqual(Buffer.compare(Buffer.from(await file.arrayBuffer()), fs.readFileSync(png)), 0, 'raw bytes intact');
    assert.strictEqual(call.headers['X-Atlassian-Token'], 'no-check');
    const headerNames = Object.keys(call.headers).map((h) => h.toLowerCase());
    assert.ok(!headerNames.includes('content-type'), 'fetch composes the multipart boundary itself');
  });

  await test('uploadAttachment with opts.bytes sends that buffer verbatim — not a re-read of the file', async () => {
    const dir = proj();
    const png = path.join(dir, 'shot.png');
    fs.writeFileSync(png, Buffer.from('what is on disk now'));
    const checked = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue/PROJ-44/attachments', json: [{ id: '9002', content: `${BASE}/a/9002` }] }]);
    const a = createAdapter({ cwd: dir, fetch: f });
    const d = await a.uploadAttachment(png, { issueId: 'PROJ-44', execute: false, bytes: checked });
    assert.match(d.body, /"shot\.png", 8 bytes/, 'the dry-run size is the size that will be sent');
    await a.uploadAttachment(png, { issueId: 'PROJ-44', execute: true, bytes: checked });
    const file = f.calls[0].body.get('file');
    assert.strictEqual(Buffer.compare(Buffer.from(await file.arrayBuffer()), checked), 0, 'the given bytes travel');
    await assert.rejects(() => a.uploadAttachment(png, { issueId: 'PROJ-44', execute: true, bytes: 'not a buffer' }),
      (e) => e.exitCode === 2 && /opts\.bytes must be a Buffer/.test(e.message));
    assert.strictEqual(f.calls.length, 1, 'a bad bytes option sends nothing');
  });

  await test('uploadAttachment without opts.issueId is a named exit-2 error (Jira has no unparented upload)', async () => {
    const dir = proj();
    const png = path.join(dir, 'shot.png');
    fs.writeFileSync(png, Buffer.alloc(10));
    const f = fakeFetch([]);
    const a = createAdapter({ cwd: dir, fetch: f });
    await assert.rejects(() => a.uploadAttachment(png, { execute: true }), (e) => {
      assert.strictEqual(e.exitCode, 2);
      assert.match(e.message, /issueId/);
      return true;
    });
    await assert.rejects(() => a.uploadAttachment(png, { execute: false }), /issueId/);
    assert.strictEqual(f.calls.length, 0);
  });

  // ── transition ──────────────────────────────────────────────────────────────
  await test('transition resolves by id or case-insensitive name, POSTs {transition:{id}}; dry run reads but sends no write', async () => {
    const TRANSITIONS = { transitions: [
      { id: '11', name: 'To Do', to: { name: 'To Do' } },
      { id: '31', name: 'Done', to: { name: 'Done' } },
    ] };
    const f = fakeFetch([
      { method: 'GET', match: '/rest/api/3/issue/PROJ-12/transitions', json: TRANSITIONS },
      { method: 'POST', match: '/rest/api/3/issue/PROJ-12/transitions', status: 204, text: '' },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const d = await a.transition('PROJ-12', 'done', { execute: false });
    assert.strictEqual(d.method, 'POST');
    assert.deepStrictEqual(d.body, { transition: { id: '31' } });
    assert.strictEqual(d.transition.name, 'Done', 'the descriptor carries the resolved transition');
    assert.strictEqual(f.calls.filter((c) => c.method === 'POST').length, 0, 'dry run sends no write');
    const r = await a.transition('PROJ-12', '31', { execute: true });
    assert.strictEqual(r.id, 'PROJ-12');
    assert.strictEqual(r.transition.id, '31');
    const post = f.calls.find((c) => c.method === 'POST');
    assert.deepStrictEqual(JSON.parse(post.body), { transition: { id: '31' } });
  });

  await test('transition with no match fails CLOSED listing the REAL available transitions (never guessed)', async () => {
    const f = fakeFetch([{ method: 'GET', match: '/transitions', json: { transitions: [{ id: '11', name: 'To Do' }, { id: '21', name: 'In Progress' }] } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await assert.rejects(() => a.transition('PROJ-12', 'Done', { execute: true }), (e) => {
      assert.ok(e instanceof TrackerError);
      assert.match(e.serverMessage, /To Do/);
      assert.match(e.serverMessage, /In Progress/);
      return true;
    });
    assert.strictEqual(f.calls.filter((c) => c.method === 'POST').length, 0);
  });

  // ── comments ────────────────────────────────────────────────────────────────
  await test('addComment wraps a plain string via toAdf; a prebuilt ADF doc passes through', async () => {
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue/PROJ-3/comment', json: { id: '5001' } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const r = await a.addComment('PROJ-3', 'retested — fixed', { execute: true });
    assert.strictEqual(r.id, '5001');
    const body = JSON.parse(f.calls[0].body);
    assert.strictEqual(body.body.type, 'doc');
    assert.strictEqual(body.body.content[0].content[0].text, 'retested — fixed');
    const prebuilt = { type: 'doc', version: 1, content: [] };
    await a.addComment('PROJ-3', prebuilt, { execute: true });
    assert.deepStrictEqual(JSON.parse(f.calls[1].body).body, prebuilt);
    const d = await a.addComment('PROJ-3', 'dry', { execute: false });
    assert.strictEqual(d.method, 'POST');
    assert.strictEqual(f.calls.length, 2, 'dry run sent nothing');
  });

  // ── capability flags + honest gaps ─────────────────────────────────────────
  await test('capability flags exactly as designed (dialect json, query jql, every gap declared)', async () => {
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([]) });
    assert.strictEqual(a.name, 'jira');
    assert.deepStrictEqual(a.capabilities, {
      validateOnly: false,
      attachments: true,
      testPlans: false,
      testRuns: false,
      relations: { parent: true, child: true, related: true, testedBy: false, attachedFile: false },
      dialect: 'json',
      query: 'jql',
      deleteWorkItem: false,
      transitions: true,
      comments: true,
      sprints: true,
      batchRead: true,
      mentions: true,
    });
  });

  await test('test-plan/run ops throw TrackerErrors naming their capability flag (backstops behind flag branching)', async () => {
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([]) });
    for (const [op, args, flag] of [
      ['listSuites', [3], 'testPlans'],
      ['listSuiteCases', [3, 4], 'testPlans'],
      ['getPoint', [3, 4, 5], 'testPlans'],
      ['addCaseToSuite', [3, 4, 5, {}], 'testPlans'],
      ['listRunResults', [55], 'testRuns'],
      ['createRun', [{}, {}], 'testRuns'],
      ['updateRunResults', [55, [], {}], 'testRuns'],
      ['updateRun', [55, {}, {}], 'testRuns'],
    ]) {
      await assert.rejects(() => a[op](...args), (e) => {
        assert.ok(e instanceof TrackerError, `${op} throws TrackerError`);
        assert.ok(e.message.includes(flag), `${op} names ${flag}: ${e.message}`);
        return true;
      });
    }
  });

  await test('deleteWorkItem is never offered: it throws naming the permanent-only delete and the flag', async () => {
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([]) });
    await assert.rejects(() => a.deleteWorkItem('PROJ-1', { execute: true }), (e) => {
      assert.ok(e instanceof TrackerError);
      assert.match(e.message, /permanent/i);
      assert.match(e.message, /deleteWorkItem/);
      return true;
    });
  });

  await test('webUrl is exposed: {base}/browse/{key}', async () => {
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([]) });
    assert.strictEqual(a.webUrl('PROJ-12'), `${BASE}/browse/PROJ-12`);
  });

  // ── dry run: execute:false sends NOTHING, descriptors are redacted ─────────
  await test('every write with execute:false sends nothing and returns a redacted descriptor', async () => {
    const dir = proj({ envLines: '' }); // no credentials on purpose: a dry run must not even need them
    const png = path.join(dir, 'shot.png');
    fs.writeFileSync(png, Buffer.alloc(10));
    const f = fakeFetch([]);
    const a = createAdapter({ cwd: dir, fetch: f });
    const descriptors = [
      await a.createWorkItem('Bug', { fields: { summary: 't' } }, { execute: false }),
      await a.updateWorkItem('PROJ-5', { fields: { summary: 't' } }, { execute: false }),
      await a.addRelation('PROJ-5', 'Relates', 'PROJ-9', { execute: false }),
      await a.uploadAttachment(png, { issueId: 'PROJ-5', execute: false }),
      await a.addComment('PROJ-5', 'note', { execute: false }),
    ];
    assert.strictEqual(f.calls.length, 0, 'zero requests sent');
    for (const d of descriptors) {
      assert.ok(d.method && d.url, 'descriptor carries method + url');
      assert.strictEqual(d.headers.authorization, '<Basic ***, not printed>');
      assert.ok(!JSON.stringify(d).includes(SENTINEL_TOKEN));
    }
    assert.strictEqual(descriptors[3].headers['x-atlassian-token'], 'no-check');
    assert.match(JSON.stringify(descriptors[3].body), /shot\.png/);
  });

  // ── error contract ──────────────────────────────────────────────────────────
  await test('non-2xx: TrackerError joins errorMessages[] + errors{} into serverMessage, body capped at 500 chars', async () => {
    const errBody = JSON.stringify({
      errorMessages: ['Field \'priority\' is required.'],
      errors: { assignee: 'User does not exist.' },
      pad: 'x'.repeat(2000),
    });
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue', status: 400, text: errBody }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await assert.rejects(() => a.createWorkItem('Bug', { fields: { summary: 't' } }, { execute: true }), (e) => {
      assert.ok(e instanceof TrackerError);
      assert.strictEqual(e.op, 'createWorkItem');
      assert.strictEqual(e.status, 400);
      assert.match(e.serverMessage, /priority.*required/);
      assert.match(e.serverMessage, /assignee: User does not exist/);
      assert.ok(e.body.length <= 500);
      return true;
    });
  });

  await test('a timeout aborts cleanly into a TrackerError (never a raw fetch error)', async () => {
    const keepAlive = setTimeout(() => {}, 5000);
    const hanging = (url, opts) => new Promise((resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
    });
    const a = createAdapter({ cwd: proj(), fetch: hanging, timeoutMs: 25 });
    try {
      await assert.rejects(() => a.getWorkItem('PROJ-1'), (e) => {
        assert.ok(e instanceof TrackerError);
        assert.match(e.serverMessage, /timed out after 25ms/);
        return true;
      });
    } finally { clearTimeout(keepAlive); }
  });

  await test('a network-level failure is wrapped, not rethrown raw', async () => {
    const dead = async () => { throw new Error('getaddrinfo ENOTFOUND example.atlassian.net'); };
    const a = createAdapter({ cwd: proj(), fetch: dead });
    await assert.rejects(() => a.getWorkItem('PROJ-1'), (e) => e instanceof TrackerError && /ENOTFOUND/.test(e.serverMessage));
  });

  // ── structural: nothing in the lib can spawn a process ─────────────────────
  await test('no child_process anywhere in scripts/lib/tracker/ (structural source read)', async () => {
    const root = path.join(__dirname, '..');
    const offenders = [];
    (function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
          const src = fs.readFileSync(full, 'utf8');
          if (/child_process|spawnSync|execSync/.test(src)) offenders.push(entry.name);
        }
      }
    })(root);
    assert.deepStrictEqual(offenders, [], 'the tracker lib must never compose a command line');
  });

  // ── sentinel sweep: credentials appear in ZERO bytes of anything returned ──
  await test('sentinel token/email absent from every return value and every error of a full op sweep', async () => {
    const f = fakeFetch([
      { match: '/rest/api/3/issue/PROJ-1', json: { key: 'PROJ-1', fields: {} } },
      { method: 'POST', match: '/search/jql', json: { issues: [] } },
      { method: 'POST', match: '/rest/api/3/issue', json: { key: 'PROJ-2' } },
    ]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const outputs = [];
    outputs.push(await a.getWorkItem('PROJ-1'));
    outputs.push(await a.findByTitle('Bug', 't'));
    outputs.push(await a.createWorkItem('Bug', { fields: { summary: 't' } }, { execute: true }));
    try { await createAdapter({ cwd: proj(), fetch: fakeFetch([{ match: '/rest/api/3/issue/PROJ-1', status: 500, text: 'boom' }]) }).getWorkItem('PROJ-1'); }
    catch (e) { outputs.push({ msg: e.message, own: { ...e } }); }
    const all = JSON.stringify(outputs);
    assert.ok(!all.includes(SENTINEL_TOKEN), 'raw token leaked');
    assert.ok(!all.includes(SENTINEL_B64), 'base64 auth pair leaked');
    assert.ok(!all.includes(SENTINEL_EMAIL), 'the email is credential material too');
  });

  // ── CI guard (invariant 4 / ci-quality-gate): no tracker writes in CI mode ──
  // Exact parity with the ADO adapter's choke-point guard (same refusal, same
  // wording/shape; reads and dry-run descriptors unaffected).
  await test('under AGENTEX_CI=1 every write with execute:true is refused (exit-2 error, ci-mode, ZERO requests)', async () => {
    process.env.AGENTEX_CI = '1';
    try {
      const dir = proj();
      const png = path.join(dir, 'shot.png');
      fs.writeFileSync(png, Buffer.alloc(4096));
      const f = fakeFetch([]);
      const a = createAdapter({ cwd: dir, fetch: f });
      const writes = [
        () => a.createWorkItem('Bug', { fields: { summary: 't' } }, { execute: true }),
        () => a.updateWorkItem('PROJ-42', { fields: { summary: 'y' } }, { execute: true }),
        () => a.addRelation('PROJ-42', 'Relates', 'PROJ-9', { execute: true }),
        () => a.addRelation('PROJ-42', 'parent', 'PROJ-9', { execute: true }),
        () => a.uploadAttachment(png, { issueId: 'PROJ-42', execute: true }),
        () => a.transition('PROJ-42', 'Done', { execute: true }),
        () => a.addComment('PROJ-42', 'note', { execute: true }),
      ];
      for (const w of writes) {
        await assert.rejects(w, (e) => {
          assert.match(e.message, /ci-mode: tracker writes are disabled in CI/);
          assert.strictEqual(e.exitCode, 2, 'the refusal is environment-class (2), never a product failure (1)');
          return true;
        });
      }
      assert.strictEqual(f.calls.length, 0, 'the guard refuses BEFORE any request leaves the machine');
    } finally { delete process.env.AGENTEX_CI; }
  });

  await test('under AGENTEX_CI=1 execute:false descriptors and reads are UNAFFECTED', async () => {
    process.env.AGENTEX_CI = '1';
    try {
      const f = fakeFetch([
        { match: '/rest/api/3/issue/PROJ-1', json: { key: 'PROJ-1', fields: {} } },
        { method: 'POST', match: '/search/jql', json: { issues: [] } },
      ]);
      const a = createAdapter({ cwd: proj(), fetch: f });
      assert.strictEqual((await a.getWorkItem('PROJ-1')).key, 'PROJ-1', 'reads still work');
      assert.deepStrictEqual(await a.findByTitle('Bug', 't'), [], 'query reads still work');
      const d = await a.createWorkItem('Bug', { fields: { summary: 't' } }, { execute: false });
      assert.strictEqual(d.method, 'POST', 'the dry-run descriptor path is untouched');
      assert.strictEqual(f.calls.filter((c) => c.method !== 'GET' && !c.url.includes('/search/jql')).length, 0, 'still zero writes');
    } finally { delete process.env.AGENTEX_CI; }
  });

  await test('without AGENTEX_CI the same writes go through (the guard keys on the env var alone)', async () => {
    const f = fakeFetch([{ method: 'POST', match: '/rest/api/3/issue', json: { key: 'PROJ-77' } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const r = await a.createWorkItem('Bug', { fields: { summary: 't' } }, { execute: true });
    assert.strictEqual(r.id, 'PROJ-77');
  });

  // ── neutral reads (additive): getStory / listChildren / listSprintStories ──
  // Flow-free by contract: no CLI text, no estimation wording, no story-type rule.
  const { openSprintJql } = require('./jira.js');
  const FLOW_WORDS = ['--', 're-run', 'bundled', 'config/project.json'];
  const assertFlowFree = (r) => {
    const s = JSON.stringify(r);
    for (const w of FLOW_WORDS) assert.ok(!s.includes(w), `result carries flow text "${w}": ${s}`);
  };
  const ISSUE_1 = { key: 'PROJ-1', fields: {
    issuetype: { name: 'Story' }, summary: 'One', status: { name: 'In Progress' },
    subtasks: [
      { key: 'PROJ-11', fields: { summary: '[Testing] A', status: { name: 'To Do' } } },
      { key: 'PROJ-12', fields: { summary: 'Build it' } },
      null,
      { key: 'PROJ-13' },
    ],
  } };
  const SP = 'customfield_10020';
  const iss = (key, sprints) => ({ key, fields: { summary: key, [SP]: sprints } });
  const S7 = { id: 7, name: 'Sprint 7', state: 'active' };
  const S8 = { id: 8, name: 'Sprint 8', state: 'active' };
  const OLD = { id: 6, name: 'Sprint 6', state: 'closed' };
  const searchRoute = (issues) => ({ method: 'POST', match: '/search/jql', json: { issues } });
  const TWO = [iss('PROJ-9', [OLD, S8]), iss('PROJ-1', [S7]), iss('PROJ-3', [S8])];
  const sprintRead = (f, opts = {}) => createAdapter({ cwd: proj(), fetch: f })
    .listSprintStories({ storyType: 'Story', sprint: null, board: null, sprintFieldId: SP, ...opts });

  await test('PINNED: openSprintJql(k, s) is byte-identical to the 319619c current-sprint JQL', async () => {
    assert.strictEqual(openSprintJql('PROJ', 'Story'), 'project = "PROJ" AND issuetype = "Story" AND sprint in openSprints() ORDER BY key');
    assert.strictEqual(openSprintJql('My "Q" Proj', 'User Story'),
      'project = "My \\"Q\\" Proj" AND issuetype = "User Story" AND sprint in openSprints() ORDER BY key');
  });

  await test('getStory: exactly ONE request, identical to getWorkItem(ref); neutral shape + raw', async () => {
    const f1 = fakeFetch([{ match: '/issue/PROJ-1?', json: ISSUE_1 }]);
    await createAdapter({ cwd: proj(), fetch: f1 }).getWorkItem('PROJ-1');
    const f2 = fakeFetch([{ match: '/issue/PROJ-1?', json: ISSUE_1 }]);
    const s = await createAdapter({ cwd: proj(), fetch: f2 }).getStory('PROJ-1');
    assert.deepStrictEqual(f2.calls.map((c) => [c.method, c.url, c.body]), f1.calls.map((c) => [c.method, c.url, c.body]));
    assert.deepStrictEqual(Object.keys(s), ['id', 'type', 'title', 'state', 'url', 'raw']);
    assert.deepStrictEqual([s.id, s.type, s.title, s.state, s.url], ['PROJ-1', 'Story', 'One', 'In Progress', `${BASE}/browse/PROJ-1`]);
    assert.deepStrictEqual(s.raw, ISSUE_1);
  });

  await test('getStory is TOTAL on an empty body (id falls back to the ref); transport errors propagate UNWRAPPED', async () => {
    const s = await createAdapter({ cwd: proj(), fetch: fakeFetch([{ match: '/issue/PROJ-1?', text: '' }]) }).getStory('PROJ-1');
    assert.deepStrictEqual([s.id, s.type, s.title, s.state, s.raw], ['PROJ-1', null, null, null, null]);
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([{ match: '/issue/PROJ-1?', status: 404, text: JSON.stringify({ errorMessages: ['gone'] }) }]) });
    let direct; try { await a.getWorkItem('PROJ-1'); } catch (e) { direct = e; }
    let viaStory; try { await a.getStory('PROJ-1'); } catch (e) { viaStory = e; }
    assert.ok(viaStory instanceof TrackerError);
    assert.strictEqual(viaStory.message, direct.message);
  });

  await test('listChildren: from fields.subtasks with ZERO requests, all entries in order, null-safe per entry', async () => {
    const f = fakeFetch([]);
    const kids = await createAdapter({ cwd: proj(), fetch: f }).listChildren({ id: 'PROJ-1', raw: ISSUE_1 });
    assert.strictEqual(f.calls.length, 0);
    assert.deepStrictEqual(kids, [
      { id: 'PROJ-11', title: '[Testing] A', state: 'To Do' },
      { id: 'PROJ-12', title: 'Build it', state: null },
      { id: undefined, title: '', state: null },
      { id: 'PROJ-13', title: '', state: null },
    ]);
  });

  await test('listChildren: REJECTS when the read carried no subtasks array (incl. an empty body)', async () => {
    const a = createAdapter({ cwd: proj(), fetch: fakeFetch([]) });
    await assert.rejects(a.listChildren({ id: 'PROJ-1', raw: { key: 'PROJ-1', fields: { summary: 'x' } } }), /subtasks/);
    await assert.rejects(a.listChildren({ id: 'PROJ-1', raw: null }), /subtasks/);
  });

  await test('listSprintStories: ONE JQL query — openSprintJql + fields [summary, <sprint field>] (summary only without one)', async () => {
    const f1 = fakeFetch([searchRoute([iss('PROJ-1', [S7])])]);
    await sprintRead(f1);
    const b1 = JSON.parse(f1.calls[0].body);
    assert.strictEqual(f1.calls.length, 1);
    assert.strictEqual(b1.jql, openSprintJql('PROJ', 'Story'));
    assert.deepStrictEqual(b1.fields, ['summary', SP]);
    const f2 = fakeFetch([searchRoute(TWO)]);
    const r2 = await sprintRead(f2, { sprintFieldId: null, storyType: 'User Story' });
    assert.deepStrictEqual(JSON.parse(f2.calls[0].body).fields, ['summary']);
    assert.strictEqual(JSON.parse(f2.calls[0].body).jql, openSprintJql('PROJ', 'User Story'));
    assert.deepStrictEqual(r2, { ok: true, sprint: null, refs: ['PROJ-9', 'PROJ-1', 'PROJ-3'] }, 'no sprint field: every key kept, no board read');
    assert.strictEqual(f2.calls.length, 1);
  });

  await test('listSprintStories: one open sprint -> ok with that sprint; closed sprint values are ignored', async () => {
    const f = fakeFetch([searchRoute([iss('PROJ-1', [OLD, S7]), iss('PROJ-3', [S7])])]);
    const r = await sprintRead(f, { board: '42' });
    assert.deepStrictEqual(r, { ok: true, sprint: { id: 7, name: 'Sprint 7' }, refs: ['PROJ-1', 'PROJ-3'] });
    assert.strictEqual(f.calls.length, 1, 'a board is consulted only when the read spans more than one sprint');
    assertFlowFree(r);
  });

  await test('listSprintStories: opts.sprint filters by name OR id, with no further request', async () => {
    const f1 = fakeFetch([searchRoute(TWO)]);
    const r1 = await sprintRead(f1, { sprint: 'Sprint 8', board: '42' });
    assert.deepStrictEqual(r1, { ok: true, sprint: { id: 8, name: 'Sprint 8' }, refs: ['PROJ-9', 'PROJ-3'] });
    assert.strictEqual(f1.calls.length, 1);
    const r2 = await sprintRead(fakeFetch([searchRoute(TWO)]), { sprint: '7' });
    assert.deepStrictEqual(r2, { ok: true, sprint: { id: 7, name: 'Sprint 7' }, refs: ['PROJ-1'] });
    const r3 = await sprintRead(fakeFetch([searchRoute(TWO)]), { sprint: 'Sprint 6' });
    assert.deepStrictEqual(r3, { ok: true, sprint: null, refs: [] }, 'a closed sprint never matches; empty is a fact, not a condition');
  });

  await test('listSprintStories: >1 sprint, no board -> multiple-open-sprints, distinct first-seen UNSORTED names, no further request', async () => {
    const f = fakeFetch([searchRoute([...TWO, iss('PROJ-4', [S8])])]);
    const r = await sprintRead(f);
    assert.deepStrictEqual(r, { ok: false, condition: 'multiple-open-sprints', data: { sprints: ['Sprint 8', 'Sprint 7'] } });
    assert.strictEqual(f.calls.length, 1);
    assertFlowFree(r);
  });

  await test('listSprintStories: board steering — listBoards() (default project URL) then listSprints(id, active); id match before name', async () => {
    const f = fakeFetch([
      searchRoute(TWO),
      { match: '/rest/agile/1.0/board/42/sprint', json: { values: [S8] } },
      { match: '/rest/agile/1.0/board/7/sprint', json: { values: [S7] } },
      { match: '/rest/agile/1.0/board?projectKeyOrId=', json: { values: [{ id: 7, name: '42' }, { id: 42, name: 'Team board' }] } },
    ]);
    const r = await sprintRead(f, { board: '42' });
    assert.deepStrictEqual(f.calls.slice(1).map((c) => c.url), [
      `${BASE}/rest/agile/1.0/board?projectKeyOrId=PROJ`,
      `${BASE}/rest/agile/1.0/board/42/sprint?state=active`,
    ]);
    assert.deepStrictEqual(r, { ok: true, sprint: { id: 8, name: 'Sprint 8' }, refs: ['PROJ-9', 'PROJ-3'] });
    const byName = await sprintRead(fakeFetch([
      searchRoute(TWO),
      { match: '/rest/agile/1.0/board/7/sprint', json: { values: [S7] } },
      { match: '/rest/agile/1.0/board?projectKeyOrId=', json: { values: [{ id: 7, name: 'Team board' }] } },
    ]), { board: 'Team board' });
    assert.deepStrictEqual(byName.refs, ['PROJ-1']);
  });

  await test('listSprintStories: board-not-found stops BEFORE listSprints; data carries the raw board ids/names', async () => {
    const f = fakeFetch([searchRoute(TWO), { match: '/rest/agile/1.0/board?projectKeyOrId=', json: { values: [{ id: 42, name: 'PROJ board', type: 'scrum' }] } }]);
    const r = await sprintRead(f, { board: 'Nope' });
    assert.deepStrictEqual(r, { ok: false, condition: 'board-not-found', data: { board: 'Nope', boards: [{ id: 42, name: 'PROJ board' }] } });
    assert.ok(!f.calls.some((c) => c.url.includes('/sprint')), 'no listSprints after board-not-found');
    assertFlowFree(r);
  });

  await test('listSprintStories: board-sprint-not-unique for 0 and for 2 active sprints (API order kept)', async () => {
    const boards = { match: '/rest/agile/1.0/board?projectKeyOrId=', json: { values: [{ id: 42, name: 'PROJ board' }] } };
    const r0 = await sprintRead(fakeFetch([searchRoute(TWO), { match: '/board/42/sprint', json: { values: [] } }, boards]), { board: '42' });
    assert.deepStrictEqual(r0, { ok: false, condition: 'board-sprint-not-unique', data: { board: '42', sprints: [] } });
    const r2 = await sprintRead(fakeFetch([searchRoute(TWO), { match: '/board/42/sprint', json: { values: [S8, S7] } }, boards]), { board: '42' });
    assert.deepStrictEqual(r2, { ok: false, condition: 'board-sprint-not-unique', data: { board: '42', sprints: [{ id: 8, name: 'Sprint 8' }, { id: 7, name: 'Sprint 7' }] } });
    assertFlowFree(r0); assertFlowFree(r2);
  });

  await test('listSprintStories: transport errors from the query, listBoards and listSprints propagate UNWRAPPED', async () => {
    const e401 = { status: 401, text: JSON.stringify({ errorMessages: ['Unauthorized'] }) };
    await assert.rejects(sprintRead(fakeFetch([{ method: 'POST', match: '/search/jql', ...e401 }])),
      (e) => e instanceof TrackerError && e.op === 'query' && e.status === 401);
    await assert.rejects(sprintRead(fakeFetch([searchRoute(TWO), { match: '/rest/agile/1.0/board?', ...e401 }]), { board: '42' }),
      (e) => e instanceof TrackerError && e.op === 'listBoards');
    await assert.rejects(sprintRead(fakeFetch([searchRoute(TWO), { match: '/board/42/sprint', status: 500, text: '{}' },
      { match: '/rest/agile/1.0/board?', json: { values: [{ id: 42, name: 'b' }] } }]), { board: '42' }),
    (e) => e instanceof TrackerError && e.op === 'listSprints');
  });

  await test('listSprintStories: storyType is a REQUIRED caller parameter (no adapter default)', async () => {
    const f = fakeFetch([]);
    await assert.rejects(createAdapter({ cwd: proj(), fetch: f }).listSprintStories({ sprintFieldId: SP }), /storyType/);
    assert.strictEqual(f.calls.length, 0);
  });

  // ════ neutral reads for the tracker CLI (skill-consolidation-foundation WP-6) ════
  function fake2(routes = []) {
    const calls = []; const hits = new Map();
    const fn = async (url, opts = {}) => {
      const call = { url: String(url), method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body };
      calls.push(call);
      for (const r of routes) {
        if ((r.method || 'GET') !== call.method || !call.url.includes(r.match)) continue;
        const n = (hits.get(r) || 0) + 1; hits.set(r, n);
        const resp = r.respond ? r.respond(call, n) : r;
        const status = resp.status || 200;
        const text = resp.text !== undefined ? resp.text : JSON.stringify(resp.json ?? {});
        return { ok: status >= 200 && status < 300, status, text: async () => text };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    };
    fn.calls = calls;
    return fn;
  }
  // bulkfetch echo: every requested key except `drop`, returned in ASCENDING id order
  // (the service's order), with id = 10000 + the key's number.
  const keyNum = (k) => Number(String(k).split('-')[1]);
  const bulkEcho = (drop = []) => ({
    method: 'POST', match: '/rest/api/3/issue/bulkfetch',
    respond: (call) => {
      const b = JSON.parse(call.body);
      const keep = b.issueIdsOrKeys.filter((k) => !drop.includes(k));
      return { json: {
        issues: keep.map((k) => ({ id: String(10000 + keyNum(k)), key: k, fields: { summary: `S ${k}` } })).sort((x, y) => Number(x.id) - Number(y.id)),
        issueErrors: drop.filter((k) => b.issueIdsOrKeys.includes(k)).length
          ? [{ issueIdsOrKeys: drop.filter((k) => b.issueIdsOrKeys.includes(k)), status: 404, elementErrors: { errorMessages: ['not found'] } }] : [],
      } };
    },
  });

  await test('getWorkItems: ceil(n/100) POST issue/bulkfetch requests for 1/100/101/250 keys; input order restored', async () => {
    for (const [n, reqs] of [[1, 1], [100, 1], [101, 2], [250, 3]]) {
      const keys = Array.from({ length: n }, (_, i) => `PROJ-${n - i}`); // descending — the service answers ascending
      const f = fake2([bulkEcho()]);
      const res = await createAdapter({ cwd: proj(), fetch: f }).getWorkItems(keys, { fields: ['summary'] });
      assert.strictEqual(f.calls.length, reqs, `${n} keys`);
      assert.ok(f.calls.every((c) => c.method === 'POST' && c.url === `${BASE}/rest/api/3/issue/bulkfetch`));
      assert.ok(f.calls.every((c) => JSON.parse(c.body).issueIdsOrKeys.length <= 100));
      assert.deepStrictEqual(res.items.map((i) => i.key), keys);
      assert.deepStrictEqual(res.missing, []);
    }
  });

  await test('getWorkItems: body {issueIdsOrKeys, fields}; issueErrors -> missing; a moved key is listed in moved[], never merged', async () => {
    const f = fake2([bulkEcho(['PROJ-2'])]);
    const res = await createAdapter({ cwd: proj(), fetch: f }).getWorkItems(['PROJ-1', 'PROJ-2', 'PROJ-3'], { fields: ['summary', 'status'] });
    assert.deepStrictEqual(JSON.parse(f.calls[0].body), { issueIdsOrKeys: ['PROJ-1', 'PROJ-2', 'PROJ-3'], fields: ['summary', 'status'] });
    assert.deepStrictEqual(res.items.map((i) => i.key), ['PROJ-1', 'PROJ-3']);
    assert.deepStrictEqual(res.missing, ['PROJ-2']);
    assert.ok(!('moved' in res) || res.moved.length === 0);
    const moved = fake2([{ method: 'POST', match: '/bulkfetch', json: { issues: [{ id: '10001', key: 'PROJ-1', fields: {} }, { id: '20005', key: 'NEW-5', fields: {} }], issueErrors: [] } }]);
    const r2 = await createAdapter({ cwd: proj(), fetch: moved }).getWorkItems(['PROJ-1', 'PROJ-5']);
    assert.deepStrictEqual(r2.items.map((i) => i.key), ['PROJ-1']);
    assert.deepStrictEqual(r2.missing, ['PROJ-5'], 'the old key is missing as asked');
    assert.deepStrictEqual(r2.moved, [{ id: '20005', key: 'NEW-5', fields: {} }], 'the issue under its new key is reported, not merged');
    assert.ok(!('fields' in JSON.parse(moved.calls[0].body)), 'no fields -> the key is omitted');
  });

  await test('getWorkItems: a request by numeric id matches the returned issue id; [] reads nothing', async () => {
    const f = fake2([{ method: 'POST', match: '/bulkfetch', json: { issues: [{ id: '10007', key: 'PROJ-7', fields: {} }] } }]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    const res = await a.getWorkItems(['10007']);
    assert.deepStrictEqual(res.items.map((i) => i.key), ['PROJ-7']);
    assert.deepStrictEqual(await a.getWorkItems([]), { items: [], missing: [], moved: [] });
    assert.strictEqual(f.calls.length, 1);
  });

  await test('getWorkItem {fields}: fields= beside the existing expand; without it the URL is unchanged', async () => {
    const f = fake2([]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    await a.getWorkItem('PROJ-1', { fields: ['summary', 'description'] });
    await a.getWorkItem('PROJ-1');
    assert.strictEqual(f.calls[0].url, `${BASE}/rest/api/3/issue/PROJ-1?expand=renderedFields%2Cnames&fields=summary%2Cdescription`);
    assert.strictEqual(f.calls[1].url, `${BASE}/rest/api/3/issue/PROJ-1?expand=renderedFields%2Cnames`);
  });

  const JC = (id, name, date, text) => ({ id, author: { accountId: `acc-${name}`, displayName: name, emailAddress: `${name.toLowerCase()}@example.com` }, created: date, body: require('../adf.js').toAdf(text) });
  await test('listComments: orderBy=created, paged by startAt/maxResults=100 until total; ADF -> plain; oldest first', async () => {
    const f = fake2([{ match: '/issue/PROJ-1/comment', respond: (call, n) => (n === 1
      ? { json: { startAt: 0, maxResults: 100, total: 3, comments: [JC('1', 'Ana', '2026-01-01T10:00:00.000+0000', 'first <b> & "q"'), JC('2', 'Ben', '2026-01-02T10:00:00.000+0000', 'second\nline')] } }
      : { json: { startAt: 2, maxResults: 100, total: 3, comments: [JC('3', 'Ana', '2026-01-03T10:00:00.000+0000', 'مرحبا')] } }) }]);
    const res = await createAdapter({ cwd: proj(), fetch: f }).listComments('PROJ-1');
    assert.strictEqual(f.calls[0].url, `${BASE}/rest/api/3/issue/PROJ-1/comment?orderBy=created&startAt=0&maxResults=100`);
    assert.strictEqual(f.calls[1].url, `${BASE}/rest/api/3/issue/PROJ-1/comment?orderBy=created&startAt=2&maxResults=100`);
    assert.strictEqual(f.calls.length, 2);
    assert.deepStrictEqual(res.map((c) => c.text), ['first <b> & "q"', 'second\nline', 'مرحبا']);
    assert.deepStrictEqual(res[0], { id: '1', author: 'Ana', date: '2026-01-01T10:00:00.000+0000', text: 'first <b> & "q"', user: { id: 'acc-Ana', displayName: 'Ana', email: 'ana@example.com' } });
  });

  await test('listComments on a 404: the /myself probe runs (82fb3e9 composes); the comment request itself is not retried', async () => {
    const f = fake2([
      { match: '/rest/api/3/myself', json: { accountId: 'abc' } },
      { match: '/issue/PROJ-404/comment', status: 404, text: JSON.stringify({ errorMessages: ['Issue does not exist'] }) },
    ]);
    await assert.rejects(createAdapter({ cwd: proj(), fetch: f }).listComments('PROJ-404'), (e) => e instanceof TrackerError && e.status === 404);
    assert.deepStrictEqual(f.calls.filter((c) => !c.url.includes('/myself')).map((c) => c.url), [`${BASE}/rest/api/3/issue/PROJ-404/comment?orderBy=created&startAt=0&maxResults=100`]);
  });

  await test('listSprints pages only while isLast is false; the first request URL is unchanged', async () => {
    const f = fake2([{ match: '/rest/agile/1.0/board/9/sprint', respond: (call, n) => (n === 1
      ? { json: { maxResults: 2, startAt: 0, isLast: false, values: [{ id: 1, name: 'S1' }, { id: 2, name: 'S2' }] } }
      : { json: { maxResults: 2, startAt: 2, isLast: true, values: [{ id: 3, name: 'S3' }] } }) }]);
    const res = await createAdapter({ cwd: proj(), fetch: f }).listSprints(9, { state: 'future' });
    assert.deepStrictEqual(res.map((s) => s.id), [1, 2, 3]);
    assert.strictEqual(f.calls[0].url, `${BASE}/rest/agile/1.0/board/9/sprint?state=future`);
    assert.strictEqual(f.calls[1].url, `${BASE}/rest/agile/1.0/board/9/sprint?state=future&startAt=2`);
    const g = fake2([{ match: '/board/9/sprint', json: { values: [{ id: 1 }] } }]);
    await createAdapter({ cwd: proj(), fetch: g }).listSprints(9);
    assert.strictEqual(g.calls.length, 1, 'no isLast field -> one page, as before');
    assert.strictEqual(g.calls[0].url, `${BASE}/rest/agile/1.0/board/9/sprint`);
  });

  await test('new capability flags: batchRead, mentions, relations child/related (testedBy stays false)', async () => {
    const c = createAdapter({ cwd: proj(), fetch: fakeFetch([]) }).capabilities;
    assert.strictEqual(c.batchRead, true);
    assert.strictEqual(c.mentions, true);
    assert.deepStrictEqual(c.relations, { parent: true, child: true, related: true, testedBy: false, attachedFile: false });
  });

  await test('test-plan create ops are honest refusals on Jira naming testPlans (zero requests)', async () => {
    const f = fakeFetch([]);
    const a = createAdapter({ cwd: proj(), fetch: f });
    for (const [m, args] of [['listPlans', []], ['getPlan', [1]], ['createPlan', [{ name: 'x' }, { execute: false }]], ['createSuite', [1, { type: 'static', name: 'x', parent: 1 }, { execute: false }]], ['removeCaseFromSuite', [1, 2, [3], { execute: false }]], ['deleteTestSuite', [1, 2, { execute: false }]], ['deleteTestPlan', [1, { execute: true }]]]) {
      await assert.rejects(a[m](...args), (e) => e instanceof TrackerError && /capabilities\.testPlans: false/.test(e.message), m);
    }
    assert.strictEqual(f.calls.length, 0);
  });

  // ── listSprints: additive paging (the first request is unchanged) ────────
  await test('listSprints: a response without isLast is ONE page; the first URL is byte-identical to before', async () => {
    const f = fakeFetch([{ match: '/rest/agile/1.0/board/42/sprint', json: { values: [{ id: 7, name: 'Sprint 7' }] } }]);
    const r = await createAdapter({ cwd: proj(), fetch: f }).listSprints(42, { state: 'closed' });
    assert.deepStrictEqual(r, [{ id: 7, name: 'Sprint 7' }]);
    assert.deepStrictEqual(f.calls.map((c) => c.url), [`${BASE}/rest/agile/1.0/board/42/sprint?state=closed`]);
    const g = fakeFetch([{ match: '/rest/agile/1.0/board/42/sprint', json: { isLast: true, values: [{ id: 7 }] } }]);
    await createAdapter({ cwd: proj(), fetch: g }).listSprints(42);
    assert.deepStrictEqual(g.calls.map((c) => c.url), [`${BASE}/rest/agile/1.0/board/42/sprint`]);
  });

  await test('listSprints: follows ONLY isLast:false, with startAt, until the last page', async () => {
    const pages = [
      { isLast: false, startAt: 0, values: [{ id: 1 }, { id: 2 }] },
      { isLast: false, startAt: 2, values: [{ id: 3 }, { id: 4 }] },
      { isLast: true, startAt: 4, values: [{ id: 5 }] },
    ];
    const f = fakeFetch([{ match: '/board/42/sprint', json: (call) => pages[(Number((/startAt=(\d+)/.exec(call.url) || [0, 0])[1])) / 2] }]);
    const r = await createAdapter({ cwd: proj(), fetch: f }).listSprints(42, { state: 'closed' });
    assert.deepStrictEqual(r.map((s) => s.id), [1, 2, 3, 4, 5]);
    assert.deepStrictEqual(f.calls.map((c) => c.url.replace(BASE, '')), [
      '/rest/agile/1.0/board/42/sprint?state=closed',
      '/rest/agile/1.0/board/42/sprint?state=closed&startAt=2',
      '/rest/agile/1.0/board/42/sprint?state=closed&startAt=4',
    ]);
  });

  await test('listSprints: paging is capped at 20 pages — a 21st page refuses rather than looping', async () => {
    const f = fakeFetch([{ match: '/board/42/sprint', json: { isLast: false, values: [{ id: 1 }] } }]);
    await assert.rejects(createAdapter({ cwd: proj(), fetch: f }).listSprints(42, { state: 'closed' }),
      (e) => e instanceof TrackerError && e.op === 'listSprints' && /20 pages/.test(e.message));
    assert.strictEqual(f.calls.length, 20);
  });

  // ── neutral history reads (first-run estimation proposal) ────────────────
  const FORBIDDEN = /CompletedWork|RemainingWork|timespent|timeestimate|timetracking|aggregatetimespent|worklog|description|renderedFields/i;
  const assertFieldGuard = (calls) => {
    assert.ok(calls.length > 0, 'requests were sent');
    for (const c of calls) {
      assert.ok(!FORBIDDEN.test(c.url), `forbidden field in URL ${c.url}`);
      assert.ok(!FORBIDDEN.test(String(c.body || '')), `forbidden field in body ${c.body}`);
    }
  };
  const BOARDS = (values) => ({ match: '/rest/agile/1.0/board?projectKeyOrId=', json: { values } });
  const CLOSED = (id, values, extra = {}) => ({ match: `/rest/agile/1.0/board/${id}/sprint`, json: { values }, ...extra });
  const SPR = (id, name, completeDate, endDate) => ({ id, name, state: 'closed', ...(completeDate ? { completeDate } : {}), ...(endDate ? { endDate } : {}) });

  await test('listPastSprints: a configured board matches by id first, then by name; closed sprints newest first (completeDate || endDate; ties id desc), count taken', async () => {
    const f = fakeFetch([
      BOARDS([{ id: 7, name: '42', type: 'scrum' }, { id: 42, name: 'Team board', type: 'scrum' }]),
      CLOSED(42, [SPR(10, 'Sprint 40', '2026-08-31'), SPR(12, 'Sprint 42', null, '2026-09-28'), SPR(11, 'Sprint 41', '2026-09-14'), SPR(13, 'Sprint 42b', '2026-09-28')]),
    ]);
    const r = await createAdapter({ cwd: proj(), fetch: f }).listPastSprints({ board: '42', count: 3 });
    assert.deepStrictEqual(r, { ok: true, found: 4, board: { id: 42, name: 'Team board' }, sprints: [
      { id: 13, name: 'Sprint 42b', finishDate: '2026-09-28' },
      { id: 12, name: 'Sprint 42', finishDate: '2026-09-28' },
      { id: 11, name: 'Sprint 41', finishDate: '2026-09-14' },
    ] });
    assert.ok(f.calls[1].url.endsWith('/rest/agile/1.0/board/42/sprint?state=closed'), f.calls[1].url);
    assertFlowFree(r);
    const g = fakeFetch([BOARDS([{ id: 5, name: 'Team board', type: 'scrum' }]), CLOSED(5, [])]);
    const byName = await createAdapter({ cwd: proj(), fetch: g }).listPastSprints({ board: 'Team board', count: 2 });
    assert.deepStrictEqual(byName.board, { id: 5, name: 'Team board' });
  });

  await test('listPastSprints: board-not-found stops BEFORE listSprints; data carries the real boards', async () => {
    const f = fakeFetch([BOARDS([{ id: 5, name: 'Team board', type: 'scrum' }])]);
    const r = await createAdapter({ cwd: proj(), fetch: f }).listPastSprints({ board: 'Nope', count: 2 });
    assert.deepStrictEqual(r, { ok: false, condition: 'board-not-found', data: { board: 'Nope', boards: [{ id: 5, name: 'Team board' }] } });
    assert.ok(!f.calls.some((c) => c.url.includes('/sprint')));
    assertFlowFree(r);
  });

  await test('listPastSprints: no board configured — kanban boards are excluded; one candidate is used; several are board-ambiguous; none is an empty list', async () => {
    const one = fakeFetch([BOARDS([{ id: 1, name: 'Flow', type: 'kanban' }, { id: 2, name: 'Sprints', type: 'scrum' }]), CLOSED(2, [SPR(9, 'Sprint 9', '2026-09-01')])]);
    const r1 = await createAdapter({ cwd: proj(), fetch: one }).listPastSprints({ count: 2 });
    assert.deepStrictEqual(r1.board, { id: 2, name: 'Sprints' });
    assert.deepStrictEqual(r1.sprints.map((s) => s.id), [9]);
    const many = fakeFetch([BOARDS([{ id: 2, name: 'A', type: 'scrum' }, { id: 3, name: 'B', type: 'simple' }, { id: 1, name: 'Flow', type: 'kanban' }])]);
    const r2 = await createAdapter({ cwd: proj(), fetch: many }).listPastSprints({ count: 2 });
    assert.deepStrictEqual(r2, { ok: false, condition: 'board-ambiguous', data: { boards: [{ id: 2, name: 'A', type: 'scrum' }, { id: 3, name: 'B', type: 'simple' }] } });
    assert.strictEqual(many.calls.length, 1, 'no sprint read before the choice');
    const none = fakeFetch([BOARDS([{ id: 1, name: 'Flow', type: 'kanban' }])]);
    assert.deepStrictEqual(await createAdapter({ cwd: proj(), fetch: none }).listPastSprints({ count: 2 }), { ok: true, found: 0, sprints: [] });
  });

  await test('listPastSprints: a 400 on a non-scrum board reads as zero sprints; a 400 on a scrum board propagates', async () => {
    const simple = fakeFetch([BOARDS([{ id: 3, name: 'B', type: 'simple' }]), CLOSED(3, [], { status: 400, text: JSON.stringify({ errorMessages: ['The board does not support sprints'] }) })]);
    const r = await createAdapter({ cwd: proj(), fetch: simple }).listPastSprints({ count: 2 });
    assert.deepStrictEqual(r, { ok: true, found: 0, board: { id: 3, name: 'B' }, sprints: [] });
    const scrum = fakeFetch([BOARDS([{ id: 2, name: 'A', type: 'scrum' }]), CLOSED(2, [], { status: 400, text: JSON.stringify({ errorMessages: ['bad'] }) })]);
    await assert.rejects(createAdapter({ cwd: proj(), fetch: scrum }).listPastSprints({ count: 2 }),
      (e) => e instanceof TrackerError && e.status === 400 && e.op === 'listSprints');
  });

  await test('listPastSprints: closed sprints come from every page (the agile API lists oldest first)', async () => {
    const f = fakeFetch([BOARDS([{ id: 2, name: 'A', type: 'scrum' }]),
      { match: '/rest/agile/1.0/board/2/sprint', json: (call) => (call.url.includes('startAt=2')
        ? { isLast: true, values: [SPR(3, 'Sprint 3', '2026-03-01')] }
        : { isLast: false, values: [SPR(1, 'Sprint 1', '2026-01-01'), SPR(2, 'Sprint 2', '2026-02-01')] }) }]);
    const r = await createAdapter({ cwd: proj(), fetch: f }).listPastSprints({ count: 2 });
    assert.deepStrictEqual(r.sprints.map((s) => s.name), ['Sprint 3', 'Sprint 2']);
    assert.strictEqual(r.found, 3);
  });

  const JIRA_HISTORY = (extra = []) => [
    ...extra,
    { method: 'POST', match: '/rest/api/3/search/jql', bodyMatch: 'sprint in (', json: { issues: [
      { id: '10101', key: 'PROJ-1', fields: { summary: 'Contact preferences' } },
      { id: '10102', key: 'PROJ-2', fields: { summary: 'Checkout address form' } },
    ] } },
    { method: 'POST', match: '/rest/api/3/search/jql', bodyMatch: 'parent in (', json: { issues: [
      { id: '10201', key: 'PROJ-11', fields: { summary: '[Testing] Test Execution', parent: { key: 'PROJ-1' }, timeoriginalestimate: 7200 } },
      { id: '10202', key: 'PROJ-12', fields: { summary: '[Testing] Requirement Review', parent: { key: 'PROJ-2' }, timeoriginalestimate: 5432 } },
      { id: '10203', key: 'PROJ-13', fields: { summary: '[Testing] Automation', parent: { key: 'PROJ-2' }, timeoriginalestimate: null } },
      { id: '10204', key: 'PROJ-14', fields: { summary: 'Build it', parent: { key: 'PROJ-2' }, timeoriginalestimate: 0 } },
    ] } },
  ];

  await test('listChildEstimates: story-first — stories by sprint, then their sub-tasks by parent; Original Estimate seconds → hours', async () => {
    const f = fakeFetch(JIRA_HISTORY());
    const r = await createAdapter({ cwd: proj(), fetch: f }).listChildEstimates({ sprints: [{ id: 12, name: 'Sprint 42' }, { id: 11, name: 'Sprint 41' }], storyType: 'Story' });
    assert.strictEqual(f.calls.length, 2);
    assert.deepStrictEqual(JSON.parse(f.calls[0].body), { jql: 'project = "PROJ" AND issuetype = "Story" AND sprint in (12, 11) ORDER BY key', fields: ['summary'], maxResults: 100 });
    assert.deepStrictEqual(JSON.parse(f.calls[1].body), { jql: 'parent in ("PROJ-1", "PROJ-2") ORDER BY key', fields: ['summary', 'parent', 'timeoriginalestimate'], maxResults: 100 });
    assert.deepStrictEqual(r, {
      stories: [
        { id: 'PROJ-1', seq: 10101, title: 'Contact preferences', url: `${BASE}/browse/PROJ-1` },
        { id: 'PROJ-2', seq: 10102, title: 'Checkout address form', url: `${BASE}/browse/PROJ-2` },
      ],
      children: [
        { id: 'PROJ-11', seq: 10201, title: '[Testing] Test Execution', parentId: 'PROJ-1', hours: 2 },
        { id: 'PROJ-12', seq: 10202, title: '[Testing] Requirement Review', parentId: 'PROJ-2', hours: 1.51 },
        { id: 'PROJ-13', seq: 10203, title: '[Testing] Automation', parentId: 'PROJ-2', hours: null },
        { id: 'PROJ-14', seq: 10204, title: 'Build it', parentId: 'PROJ-2', hours: null },
      ],
      truncated: false,
    });
    assertFlowFree(r);
    assertFieldGuard(f.calls);
  });

  await test('listChildEstimates: ZERO requests for no sprints; sub-tasks are read per 100-story chunk; the query cap surfaces as truncated', async () => {
    const f0 = fakeFetch([]);
    assert.deepStrictEqual(await createAdapter({ cwd: proj(), fetch: f0 }).listChildEstimates({ sprints: [], storyType: 'Story' }),
      { stories: [], children: [], truncated: false });
    assert.strictEqual(f0.calls.length, 0);
    const keys = Array.from({ length: 101 }, (_, i) => ({ id: String(30000 + i), key: `PROJ-${i + 1}`, fields: { summary: `S${i}` } }));
    const f = fakeFetch([
      { method: 'POST', match: '/search/jql', bodyMatch: 'sprint in (', json: { issues: keys } },
      { method: 'POST', match: '/search/jql', bodyMatch: 'parent in (', json: { issues: [], nextPageToken: 'more' } },
    ]);
    const r = await createAdapter({ cwd: proj(), fetch: f }).listChildEstimates({ sprints: [{ id: 1, name: 'S' }], storyType: 'Story' });
    const parentCalls = f.calls.filter((c) => c.body.includes('parent in ('));
    assert.strictEqual(new Set(parentCalls.map((c) => JSON.parse(c.body).jql)).size, 2, 'two 100-key chunks');
    assert.strictEqual(r.truncated, true, 'the adapter query cap is reported');
    assertFieldGuard(f.calls);
  });

  await test('whoami reads GET /myself and returns the account', async () => {
    const f = fakeFetch([{ match: '/rest/api/3/myself', json: { accountId: 'acc-1', displayName: 'QA One', emailAddress: 'x@example.com' } }]);
    const who = await createAdapter({ cwd: proj(), fetch: f }).whoami();
    assert.deepStrictEqual(who, { accountId: 'acc-1', displayName: 'QA One' });
    assert.strictEqual(f.calls.length, 1);
    assert.strictEqual(f.calls[0].method, 'GET');
  });

  await test('whoami: a 401 is a credentials error naming env vars only', async () => {
    const f = fakeFetch([{ match: '/rest/api/3/myself', status: 401, text: JSON.stringify({ message: 'Unauthorized' }) }]);
    const e = await createAdapter({ cwd: proj(), fetch: f }).whoami().then(() => null, (err) => err);
    assert.ok(e instanceof TrackerError);
    assert.strictEqual(e.status, 401);
    assert.strictEqual(e.credentialHint.resolved, 'JIRA_API_TOKEN');
    assert.ok(!JSON.stringify(e).includes(SENTINEL_TOKEN) && !String(e.message).includes(SENTINEL_TOKEN));
  });

  await test('whoami: a 200 without an accountId (anonymous) is a credentials error', async () => {
    const f = fakeFetch([{ match: '/rest/api/3/myself', json: { displayName: 'Anonymous' } }]);
    const e = await createAdapter({ cwd: proj(), fetch: f }).whoami().then(() => null, (err) => err);
    assert.ok(e instanceof TrackerError);
    assert.ok(e.credentialHint, 'names the credential variables');
    assert.match(e.serverMessage, /JIRA_EMAIL/);
    assert.ok(!JSON.stringify(e).includes(SENTINEL_TOKEN));
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
