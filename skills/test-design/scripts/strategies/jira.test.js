'use strict';
// Strategy-level tests for strategies/jira.js — the members called directly with
// a hand-rolled adapter (the spine, wording and request order are pinned
// end to end by create-cases.golden.test.js).
// Run: node skills/test-design/scripts/strategies/jira.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jira = require('./jira.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const TYPES = [{ id: '1', name: 'Task', subtask: false }, { id: '2', name: 'Sub-task', subtask: true }];
const adapter = (over = {}) => ({
  name: 'jira',
  config: { base: 'https://example.atlassian.net', project: 'PROJ', storyType: 'Story', assignees: ['qa@example.com'] },
  capabilities: { validateOnly: false },
  webUrl: (k) => `https://example.atlassian.net/browse/${k}`,
  findUser: async () => [{ accountId: 'acc-1', emailAddress: 'qa@example.com' }],
  getWorkItem: async (id) => ({ key: id, fields: { issuetype: { name: 'Story' }, summary: 'S', status: { name: 'Open' } }, renderedFields: {} }),
  listIssueTypes: async () => TYPES,
  listLinkTypes: async () => [{ name: 'Relates' }],
  findByTitle: async () => [],
  listFields: async () => [{ fieldId: 'description', referenceName: 'description' }, { fieldId: 'parent', referenceName: 'parent' }],
  createWorkItem: async (type, payload, opts) => (opts.execute ? { id: 'PROJ-70', url: 'https://x/PROJ-70' } : { method: 'POST', url: 'https://x/issue', body: payload }),
  addRelation: async (id, rel, target, opts) => (opts.execute ? { id } : { method: 'POST', url: 'https://x/issueLink', body: { rel } }),
  ...over,
});
const SPEC = { storyId: 'PROJ-1', artifactType: 'Task', linkType: 'Relates', cases: [{ title: 'one', steps: [{ type: 'action', text: 'a' }, { type: 'validate', text: 'c', expected: 'd' }] }] };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-jiratest-'));

(async () => {
  await test('provider is jira; buildStepsAdf renders an ordered list with " — Expected: "', async () => {
    assert.strictEqual(jira.provider, 'jira');
    const doc = jira.buildStepsAdf(SPEC.cases[0].steps);
    const list = doc.content.find((n) => n.type === 'orderedList');
    assert.strictEqual(list.content.length, 2);
    assert.match(JSON.stringify(list.content[1]), / — Expected: d/);
  });

  await test('readStory: a non-story is exit 1; a missing AC field adds the note', async () => {
    const bad = await jira.readStory(adapter({ getWorkItem: async () => ({ key: 'PROJ-2', fields: { issuetype: { name: 'Bug' } } }) }), 'PROJ-2');
    assert.strictEqual(bad.code, 1);
    assert.match(bad.out.error.message, /"Bug", not a "Story"/);
    const ok = await jira.readStory(adapter(), 'PROJ-1');
    assert.strictEqual(ok.code, 0);
    assert.ok(ok.out.story.acceptanceCriteriaNote);
  });

  await test('validate: every contract key; never emits cacheStale; validateOnly is unsupported-on-jira; storyRef is the read key', async () => {
    const v = await jira.validate(adapter(), SPEC, {}, tmp());
    for (const k of ['blocked', 'validation', 'cacheInfo', 'cacheStale', 'ctx']) assert.ok(k in v, k);
    assert.deepStrictEqual(v.blocked, []);
    assert.strictEqual(v.cacheStale, false);
    assert.strictEqual(v.validation.validateOnly, 'unsupported-on-jira');
    assert.strictEqual(v.ctx.storyRef, 'PROJ-1');
  });

  await test('validate: no artifactType blocks with missing-artifact-type — the Q11 choice is never defaulted', async () => {
    const v = await jira.validate(adapter(), { ...SPEC, artifactType: undefined }, {}, tmp());
    assert.ok(v.blocked.some((b) => b.reason === 'missing-artifact-type'));
  });

  await test('plan: a Task is create + link; a Sub-task is one create with the parent inline', async () => {
    const a = adapter();
    const v = await jira.validate(a, SPEC, {}, tmp());
    assert.deepStrictEqual((await jira.plan(a, SPEC, v.ctx)).map((p) => p.step), ['create-artifact', 'link-artifact']);
    const sub = { ...SPEC, artifactType: 'Sub-task', linkType: undefined };
    const vs = await jira.validate(a, sub, {}, tmp());
    assert.deepStrictEqual((await jira.plan(a, sub, vs.ctx)).map((p) => p.step), ['create-artifact']);
  });

  await test('intents: create then link, pushing the created key into `created`', async () => {
    const a = adapter();
    const v = await jira.validate(a, SPEC, {}, tmp());
    const created = [];
    const list = jira.intents(a, SPEC, v.ctx, created);
    assert.deepStrictEqual(list.map((i) => i.step), ['create-artifact', 'link-artifact']);
    for (const i of list) await i.run();
    assert.deepStrictEqual(created, [{ id: 'PROJ-70', url: 'https://x/PROJ-70', title: 'one' }]);
  });

  await test('parseStepsAdf: inverse of buildStepsAdf; no list or a non-doc gives null', async () => {
    const steps = [{ type: 'action', text: 'a' }, { type: 'validate', text: 'b', expected: 'c — d' }];
    assert.deepStrictEqual(jira.parseStepsAdf(jira.buildStepsAdf(steps)), steps);
    assert.strictEqual(jira.parseStepsAdf(null), null);
    assert.strictEqual(jira.parseStepsAdf('plain text'), null);
    assert.strictEqual(jira.parseStepsAdf({ type: 'doc', version: 1, content: [] }), null);
  });

  await test('listCases: one bulk read; a link and a sub-task each once; an issue the bulk read omits keeps its link facts with a note', async () => {
    const asked = [];
    const brief = (key) => ({ key, fields: { summary: key, issuetype: { name: 'Task' }, status: { name: 'To Do' } } });
    const a = adapter({
      getWorkItem: async (id) => ({ key: id, fields: { summary: 'S', issuelinks: [
        { type: { name: 'Relates' }, outwardIssue: brief('PROJ-5') }, { type: { name: 'Blocks' }, inwardIssue: brief('PROJ-5') }, { type: { name: 'Relates' }, outwardIssue: brief('PROJ-6') },
      ], subtasks: [brief('PROJ-7')] } }),
      getWorkItems: async (keys) => { asked.push(keys); return { items: [{ key: 'PROJ-5', fields: { summary: 'five', issuetype: { name: 'Task' }, status: { name: 'To Do' }, description: jira.buildStepsAdf([{ type: 'action', text: 'a' }]) } }], missing: ['PROJ-6', 'PROJ-7'], moved: [] }; },
    });
    const r = await jira.listCases(a, 'PROJ-1', {});
    assert.deepStrictEqual(asked, [['PROJ-5', 'PROJ-6', 'PROJ-7']]);
    assert.deepStrictEqual(r.cases.map((c) => [c.id, c.via]), [['PROJ-5', 'link:Relates'], ['PROJ-6', 'link:Relates'], ['PROJ-7', 'sub-task']]);
    assert.deepStrictEqual(r.cases[0].steps, [{ type: 'action', text: 'a' }]);
    assert.strictEqual(r.cases[1].steps, null);
    assert.match(r.cases[1].stepsNote, /could not be read in full/);
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
