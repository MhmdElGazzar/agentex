'use strict';
// Tests for bug-report.js on Jira (strategies/jira.js): the same context -> prepare -> execute
// flow, Jira's shapes. All traffic is an injected fake fetch.
// Run: node skills/bug-report-azure/scripts/bug-report.jira.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('./bug-report.js');
const qaRecords = require('../../../scripts/qa-records.js');
const fx = require('./strategies/conformance/jira.fixture.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.stack || e.message}`); }
}
for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}
const NOW = () => '2026-09-08T12:00:00.000Z';
const SENTINEL = 'SENTINEL-JIRA-conformance-00112233';

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const call = { method: opts.method || 'GET', url: String(url), body: opts.body };
    calls.push(call);
    for (const r of routes) {
      if ((r.method || 'GET') !== call.method || !call.url.includes(r.match)) continue;
      if (r.bodyMatch && !(typeof call.body === 'string' && call.body.includes(r.bodyMatch))) continue;
      const resp = r.respond ? r.respond(call) : r;
      const status = resp.status || 200;
      return { ok: status < 300, status, text: async () => (resp.text !== undefined ? resp.text : JSON.stringify(resp.json ?? {})) };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

function setup({ jira, extra = [], intent } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-bug-jira-'));
  fx.project(dir, jira);
  const fetch = fakeFetch(fx.routes(extra));
  const intentFile = path.join(dir, 'intent.json');
  fs.writeFileSync(intentFile, JSON.stringify(fx.intent(dir, intent)));
  const opts = { cwd: dir, fetch, now: NOW };
  return {
    dir, fetch, intentFile, opts,
    context: (extraArgs = []) => run(['context', '--intent', intentFile, ...extraArgs], opts),
    async prepare() {
      const reviewed = await run(['context', '--intent', intentFile], opts);
      assert.strictEqual(reviewed.code, 0, JSON.stringify(reviewed.out));
      return run(['prepare', '--intent', intentFile, '--duplicate-review', reviewed.out.duplicateReview.reviewId, '--plan', path.join(dir, `plan-${Math.random().toString(16).slice(2)}.json`)], opts);
    },
  };
}
const writes = (calls) => calls.filter(fx.isWrite);
const reasons = (r) => (r.out.blocked || []).map((b) => b.reason);
const linked = (key, type, { inward = false, link = 'Relates' } = {}) => ({
  type: { name: link },
  [inward ? 'inwardIssue' : 'outwardIssue']: { key, fields: { issuetype: { name: type } } },
});
function bulk(issues) {
  return { method: 'POST', match: '/issue/bulkfetch', respond: (call) => {
    const wanted = JSON.parse(call.body).issueIdsOrKeys;
    return { json: { issues: issues.filter((i) => wanted.includes(i.key)) } };
  } };
}

(async () => {
  // ── AC 4: identity first, then the parent-scoped candidates ──────────────────────────────────
  await test('a rejected identity is dup-check-failed (exit 2); nothing is searched after /myself', async () => {
    const s = setup({ extra: [{ match: '/rest/api/3/myself', status: 401, text: JSON.stringify({ message: 'Unauthorized' }) }] });
    const r = await s.context();
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.strictEqual(r.out.blocked[0].reason, 'dup-check-failed');
    const i = s.fetch.calls.findIndex((c) => c.url.includes('/myself'));
    assert.ok(i >= 0);
    assert.strictEqual(s.fetch.calls.slice(i).some((c) => /search\/jql|bulkfetch/.test(c.url)), false);
    assert.strictEqual(writes(s.fetch.calls).length, 0);
    assert.ok(!JSON.stringify(r.out).includes(SENTINEL));
  });

  await test('an anonymous identity (200, no accountId) is dup-check-failed', async () => {
    const s = setup({ extra: [{ match: '/rest/api/3/myself', json: { displayName: 'Anonymous' } }] });
    const r = await s.context();
    assert.strictEqual(r.code, 2);
    assert.strictEqual(r.out.blocked[0].reason, 'dup-check-failed');
    assert.strictEqual(s.fetch.calls.some((c) => /search\/jql|bulkfetch/.test(c.url)), false);
  });

  await test('the parent is read first and must be the configured story type', async () => {
    const s = setup({ extra: [{ match: '/rest/api/3/issue/PROJ-9?', json: fx.STORY({ issuetype: { name: 'Task' } }) }] });
    const r = await s.context();
    assert.strictEqual(r.code, 2);
    assert.deepStrictEqual(reasons(r), ['parent-not-a-story']);
    assert.strictEqual(s.fetch.calls.some((c) => /search\/jql|bulkfetch/.test(c.url)), false, 'no discovery for a refused parent');
  });

  await test('candidates: every linked Bug (any link type, either direction) plus Bug sub-tasks, through one batch', async () => {
    const story = fx.STORY({
      issuelinks: [
        linked('PROJ-20', 'Bug'), linked('PROJ-21', 'Bug', { inward: true, link: 'Blocks' }), linked('PROJ-22', 'Task'),
      ],
      subtasks: [{ key: 'PROJ-23', fields: { issuetype: { name: 'Bug' } } }, { key: 'PROJ-24', fields: { issuetype: { name: 'Sub-task' } } }],
    });
    const issues = [20, 21, 23].map((n) => fx.BUG_ISSUE(`PROJ-${n}`, `Checkout bug ${n}`, `Repro text ${n}`));
    const s = setup({ extra: [{ match: '/rest/api/3/issue/PROJ-9?', json: story }, bulk(issues)] });
    const r = await s.context();
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.deepStrictEqual(r.out.duplicateCandidates.map((c) => c.id).sort(), ['PROJ-20', 'PROJ-21', 'PROJ-23']);
    const c = r.out.duplicateCandidates.find((x) => x.id === 'PROJ-20');
    assert.strictEqual(c.type, 'Bug');
    assert.strictEqual(c.url, 'https://example.atlassian.net/browse/PROJ-20');
    assert.strictEqual(c.reproductionSummary, 'Repro text 20');
    assert.strictEqual(s.fetch.calls.filter((x) => x.url.includes('/issue/bulkfetch')).length, 1);
    assert.strictEqual(r.out.duplicateReview.totalCandidates, 3);
    assert.strictEqual(writes(s.fetch.calls).length, 0);
  });

  await test('a hole in the candidate set, an unreadable batch, or a missing link list fails closed', async () => {
    const story = fx.STORY({ issuelinks: [linked('PROJ-20', 'Bug'), linked('PROJ-21', 'Bug')] });
    const missingOne = setup({ extra: [{ match: '/rest/api/3/issue/PROJ-9?', json: story }, bulk([fx.BUG_ISSUE('PROJ-20', 'One')])] });
    const unreadable = setup({ extra: [{ match: '/rest/api/3/issue/PROJ-9?', json: story }, { method: 'POST', match: '/issue/bulkfetch', status: 500, text: '{"errorMessages":["boom"]}' }] });
    const noLinks = setup({ extra: [{ match: '/rest/api/3/issue/PROJ-9?', json: fx.STORY({ issuelinks: undefined }) }] });
    for (const s of [missingOne, unreadable, noLinks]) {
      const r = await s.context();
      assert.strictEqual(r.code, 2, JSON.stringify(r.out));
      assert.strictEqual(r.out.blocked[0].reason, 'dup-check-failed');
      assert.strictEqual(writes(s.fetch.calls).length, 0);
    }
  });

  // ── AC 5: the project-wide mirror on Jira ────────────────────────────────────────────────────
  const mirrorBug = (key, summary, story, desc) => ({
    ...fx.BUG_ISSUE(key, summary, desc),
    fields: { ...fx.BUG_ISSUE(key, summary, desc).fields, updated: '2026-09-30T08:00:00.000+0000',
      issuelinks: story ? [{ type: { name: 'Relates' }, outwardIssue: { key: story, fields: { issuetype: { name: 'Story' } } } }] : [] },
  });
  const mirrorRoute = (issues, extra = {}) => ({ method: 'POST', match: '/search/jql', bodyMatch: 'updated >=', respond: () => (extra.status
    ? { status: extra.status, text: '{"errorMessages":["search down"]}' } : { json: { issues, ...(extra.truncated ? { nextPageToken: 'more' } : {}) } }) });

  await test('mirror: a Bug under another story is a ranked project candidate with its linked story', async () => {
    const s = setup({ jira: { bugCacheDays: 365 }, extra: [mirrorRoute([
      mirrorBug('PROJ-30', 'Payment fails at checkout with HTTP 500', 'PROJ-12', 'Click Pay; an HTTP 500 page is shown'),
      mirrorBug('PROJ-31', 'Logout button misaligned on mobile', 'PROJ-13'),
    ])] });
    const r = await s.context();
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    const top = r.out.duplicateCandidates[0];
    assert.strictEqual(top.id, 'PROJ-30');
    assert.strictEqual(top.source, 'project');
    assert.strictEqual(top.parentId, 'PROJ-12');
    assert.strictEqual(top.url, 'https://example.atlassian.net/browse/PROJ-30');
    assert.strictEqual(r.out.duplicateReview.projectWideCandidates, 2);
    assert.ok(fs.existsSync(path.join(s.dir, '.agentex', 'cache', 'bugs', 'tracker-bugs-jira.json')));
    assert.strictEqual(writes(s.fetch.calls).length, 0);
  });

  await test('mirror: a Bug already a parent-scoped candidate is not repeated; a failed search fails closed with the hint', async () => {
    const story = fx.STORY({ issuelinks: [linked('PROJ-30', 'Bug')] });
    const both = setup({ jira: { bugCacheDays: 365 }, extra: [
      { match: '/rest/api/3/issue/PROJ-9?', json: story }, bulk([fx.BUG_ISSUE('PROJ-30', 'Payment fails')]),
      mirrorRoute([mirrorBug('PROJ-30', 'Payment fails', 'PROJ-9')]),
    ] });
    const ok = await both.context();
    assert.deepStrictEqual(ok.out.duplicateCandidates.map((c) => c.id), ['PROJ-30']);
    assert.strictEqual(ok.out.duplicateCandidates[0].source, undefined);
    const down = setup({ jira: { bugCacheDays: 365 }, extra: [mirrorRoute([], { status: 503 })] });
    const r = await down.context();
    assert.strictEqual(r.code, 2);
    assert.strictEqual(r.out.blocked[0].reason, 'dup-check-failed');
    assert.match(r.out.blocked[0].message, /project-wide duplicate check failed/);
    assert.doesNotMatch(r.out.blocked[0].message, /bugCacheDays/, 'a 503 is not the window');
  });

  await test('the watchlist marks sameStory by key', async () => {
    const s = setup();
    const clock = { now: () => new Date('2026-09-01T00:00:00Z'), randomHex: () => 'a1b2' };
    const parked = await qaRecords.run(['append', '--kind', 'pendingRechecks', '--ref', 'PROJ-9', '--text', 'Re-check checkout: Pay shows an HTTP 500 error page'], { cwd: s.dir, ...clock });
    assert.strictEqual(parked.code, 0, JSON.stringify(parked.out));
    const r = await s.context();
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.strictEqual(r.out.watchlistMatches[0].sameStory, true);
  });

  await test('context --emit-intent: the shared keys plus linkType, no ADO-only keys, test case prefilled', async () => {
    const s = setup();
    const r = await run(['context', '--parent', 'proj-9', '--emit-intent'], s.opts);
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    const t = r.out.intentTemplate;
    assert.strictEqual(t.parentStoryId, 'PROJ-9');
    assert.ok('linkType' in t && !('bugCategory' in t) && !('valueArea' in t));
    assert.deepStrictEqual(Object.keys(t).slice(Object.keys(t).indexOf('parentStoryId'), Object.keys(t).indexOf('parentStoryId') + 2), ['parentStoryId', 'linkType']);
    assert.deepStrictEqual(t.testCase, { action: 'skip' });
    assert.strictEqual(r.out.testPlan.supported, false);
    assert.deepStrictEqual(r.out.choices.priority, ['Highest', 'High', 'Medium']);
    assert.deepStrictEqual(r.out.choices.linkType, ['Relates', 'Blocks']);
    assert.strictEqual(r.out.supported.severity, true);
    assert.ok(!/rest\/api|customfield_/.test(JSON.stringify(r.out)), JSON.stringify(r.out));
  });

  // ── AC 6: prepare ────────────────────────────────────────────────────────────────────────────
  await test('prepare: create -> attach (annotated before raw) -> one story link of the chosen type', async () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, 'annotated.png'), fs.readFileSync(path.join(s.dir, 'evidence.png')));
    fs.writeFileSync(s.intentFile, JSON.stringify(fx.intent(s.dir, { evidence: { attach: [path.join(s.dir, 'annotated.png'), path.join(s.dir, 'evidence.png')], reject: [] } })));
    const r = await s.prepare();
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    const plan = r.out.approval.writePlan;
    assert.deepStrictEqual(plan.map((p) => p.step), ['create-bug', 'upload-attachment', 'upload-attachment', 'link-story']);
    assert.deepStrictEqual(plan.filter((p) => p.file).map((p) => path.basename(p.file)), ['annotated.png', 'evidence.png']);
    assert.strictEqual(plan[3].effect, 'Link the Bug to story PROJ-9 (Relates)');
    assert.strictEqual(r.out.approval.bug.linkType, 'Relates');
    assert.strictEqual(r.out.approval.bug.severity, 'Critical');
    assert.deepStrictEqual(r.out.approval.validation, { validateOnly: 'unsupported-on-jira' });
    assert.deepStrictEqual(r.out.approval.testCase, { action: 'skip', reason: 'testPlans: false' });
    assert.strictEqual(r.out.approval.nothingWritten, true);
    assert.strictEqual(writes(s.fetch.calls).length, 0);
    assert.ok(!/rest\/api|customfield_|\/issueLink/.test(JSON.stringify(r.out)), JSON.stringify(r.out));
  });

  await test('prepare: no severity field on the screen says so on the approval', async () => {
    const meta = fx.BUG_META(); meta.fields = meta.fields.filter((f) => f.fieldId !== 'customfield_10040');
    const s = setup({ extra: [{ match: '/issue/createmeta/PROJ/issuetypes/10003', json: meta }] });
    const r = await s.prepare();
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.strictEqual(r.out.approval.bug.severity.omitted, true);
    assert.match(r.out.approval.bug.severity.note, /severity is omitted/);
  });

  await test('prepare: a missing link type blocks with the live options; an unknown one too', async () => {
    const none = setup({ jira: { bugLinkType: undefined } });
    const a = await none.prepare();
    assert.strictEqual(a.code, 2);
    assert.ok(reasons(a).includes('missing-link-type'));
    assert.deepStrictEqual(a.out.blocked.find((b) => b.reason === 'missing-link-type').options, ['Relates', 'Blocks']);
    const unknown = setup({ intent: { linkType: 'Duplicates' } });
    const b = await unknown.prepare();
    assert.strictEqual(b.code, 2);
    assert.ok(reasons(b).includes('link-type-not-found'));
    assert.strictEqual(writes(none.fetch.calls).length + writes(unknown.fetch.calls).length, 0);
  });

  await test('prepare: an unknown, ambiguous or failed assignee lookup, and a bad priority name, each block with nothing written', async () => {
    const gone = setup({ extra: [{ match: '/rest/api/3/user/search', json: [] }] });
    assert.ok(reasons(await gone.prepare()).includes('assignee-not-found'));
    const two = setup({ extra: [{ match: '/rest/api/3/user/search', json: [{ accountId: 'a1', displayName: 'One' }, { accountId: 'a2', displayName: 'Two' }] }] });
    const amb = await two.prepare();
    assert.ok(reasons(amb).includes('assignee-ambiguous'));
    assert.strictEqual(amb.out.blocked.find((b) => b.reason === 'assignee-ambiguous').options.length, 2);
    const pri = setup({ intent: { priority: 'Urgent' } });
    const bad = await pri.prepare();
    assert.strictEqual(bad.code, 2);
    assert.ok(bad.out.blocked.some((b) => b.options && b.options.includes('High')), JSON.stringify(bad.out.blocked));
    for (const s of [gone, two, pri]) assert.strictEqual(writes(s.fetch.calls).length, 0);
  });

  await test('context: a project without a Bug type blocks with the real types before the field cache is read', async () => {
    const s = setup({ extra: [{ match: '/issue/createmeta/PROJ/issuetypes', json: { issueTypes: [{ id: '10001', name: 'Story', subtask: false }, { id: '10004', name: 'Defect', subtask: false }] } }] });
    const r = await s.context();
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.strictEqual(r.out.blocked[0].reason, 'no-bug-type');
    assert.deepStrictEqual(r.out.blocked[0].options, ['Story', 'Defect']);
    assert.strictEqual(s.fetch.calls.some((c) => /issuetypes\/\d+/.test(c.url)), false);
  });

  await test('prepare: a required field the flow cannot supply blocks as unsupported-required-field', async () => {
    const s = setup({ extra: [{ match: '/issue/createmeta/PROJ/issuetypes/10003', json: fx.BUG_META([{ fieldId: 'customfield_10099', name: 'Release train', required: true }]) }] });
    const r = await s.prepare();
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.ok(reasons(r).includes('unsupported-required-field'));
    assert.ok(!JSON.stringify(r.out.blocked).includes('customfield_10099'));
  });

  // ── AC 7: capability gaps ────────────────────────────────────────────────────────────────────
  await test('a test-case action fail-existing / create-new exits 2 naming testPlans and testRuns, with zero requests', async () => {
    for (const action of ['fail-existing', 'create-new']) {
      const s = setup({ intent: { testCase: { action, planId: 3, testCaseId: 77 } } });
      const r = await run(['prepare', '--intent', s.intentFile, '--duplicate-review', 'x', '--plan', path.join(s.dir, 'p.json')], s.opts);
      assert.strictEqual(r.code, 2, JSON.stringify(r.out));
      assert.strictEqual(r.out.blocked[0].reason, 'capability-unsupported');
      assert.deepStrictEqual(r.out.blocked[0].flags, ['testPlans', 'testRuns']);
      assert.strictEqual(s.fetch.calls.length, 0);
      assert.strictEqual(fs.existsSync(path.join(s.dir, 'p.json')), false);
    }
  });

  await test('a value for an ADO-only intent key blocks rather than being dropped; no test-plan route is ever requested', async () => {
    const s = setup({ intent: { bugCategory: 'Functional' } });
    const r = await s.prepare();
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.ok(r.out.blocked.some((b) => b.reason === 'not-on-this-tracker' && b.field === 'bugCategory'));
    const ok = setup();
    await ok.prepare();
    assert.strictEqual([...s.fetch.calls, ...ok.fetch.calls].some((c) => /testplan|\/test\/|_apis/i.test(c.url)), false);
  });

  // ── AC 8: execute ────────────────────────────────────────────────────────────────────────────
  async function prepared(s) {
    const p = await s.prepare();
    assert.strictEqual(p.code, 0, JSON.stringify(p.out));
    return p;
  }

  await test('execute re-validates, then creates, attaches, links, with an exact ledger', async () => {
    const s = setup();
    const p = await prepared(s);
    const before = s.fetch.calls.length;
    const r = await run(['execute', '--plan', p.out.planFile], s.opts);
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.deepStrictEqual(r.out.ledger.map((l) => `${l.step}:${l.status}`), ['create-bug:done', 'upload-attachment:done', 'link-story:done']);
    assert.strictEqual(r.out.created.bug.bugId, 'PROJ-101');
    const after = s.fetch.calls.slice(before);
    assert.ok(after.findIndex((c) => c.url.includes('/issue/PROJ-9?')) < after.findIndex(fx.isWrite), 'the parent is re-read before the first write');
    assert.deepStrictEqual(writes(after).map((c) => c.url.replace(/^.*\/rest\/api\/3\//, '')), ['issue', 'issue/PROJ-101/attachments', 'issueLink']);
    assert.ok(!/rest\/api|customfield_/.test(JSON.stringify(r.out)), JSON.stringify(r.out));
  });

  await test('a failure at create, at attachment 2, or at the link exits 1 with the exact ledger and no retry', async () => {
    const twoShots = (s) => fs.writeFileSync(s.intentFile, JSON.stringify(fx.intent(s.dir, { evidence: { attach: [path.join(s.dir, 'evidence.png'), path.join(s.dir, 'evidence2.png')], reject: [] } })));
    const cases = [
      { name: 'create', fail: (c) => fx.isWrite(c) && /\/rest\/api\/3\/issue$/.test(c.url), expect: ['failed', 'not-attempted', 'not-attempted', 'not-attempted'] },
      { name: 'attach 2', fail: (c) => c.url.includes('/attachments') && c.attempt === 2, expect: ['done', 'done', 'failed', 'not-attempted'] },
      { name: 'link', fail: (c) => c.url.endsWith('/issueLink'), expect: ['done', 'done', 'done', 'failed'] },
    ];
    for (const c of cases) {
      const s = setup();
      fs.copyFileSync(path.join(s.dir, 'evidence.png'), path.join(s.dir, 'evidence2.png'));
      twoShots(s);
      const p = await prepared(s);
      let attachments = 0;
      const base = s.opts.fetch;
      const failing = async (url, opts = {}) => {
        const call = { method: opts.method || 'GET', url: String(url) };
        if (call.url.includes('/attachments')) call.attempt = ++attachments;
        if (c.fail(call)) { base.calls.push({ ...call }); return { ok: false, status: 500, text: async () => '{"errorMessages":["denied"]}' }; }
        return base(url, opts);
      };
      failing.calls = base.calls;
      const writesBefore = writes(base.calls).length;
      const r = await run(['execute', '--plan', p.out.planFile], { ...s.opts, fetch: failing });
      assert.strictEqual(r.code, 1, `${c.name}: ${JSON.stringify(r.out)}`);
      assert.deepStrictEqual(r.out.ledger.map((l) => l.status), c.expect, c.name);
      if (c.name !== 'create') assert.strictEqual(r.out.created.bug.bugId, 'PROJ-101');
      assert.strictEqual(r.out.created.bug.attachments === undefined ? 0 : r.out.created.bug.attachments.length, c.name === 'attach 2' ? 1 : (c.name === 'link' ? 2 : 0), `${c.name}: landed attachments`);
      const attempted = r.out.ledger.filter((l) => l.status !== 'not-attempted').length;
      assert.strictEqual(writes(base.calls).length - writesBefore, attempted, `${c.name}: no retry, nothing after the failure`);
      assert.ok(!/rest\/api|customfield_/.test(JSON.stringify(r.out)), JSON.stringify(r.out));
    }
  });

  await test('a Jira plan carries the Jira plan kind, so it never crosses trackers', async () => {
    const s = setup();
    const p = await prepared(s);
    const artifact = JSON.parse(fs.readFileSync(p.out.planFile, 'utf8'));
    assert.strictEqual(artifact.kind, 'agentex.jira-bug-plan');
    assert.strictEqual(artifact.approval.bug.template.configured, false);
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
