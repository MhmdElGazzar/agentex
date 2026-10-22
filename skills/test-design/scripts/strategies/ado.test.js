'use strict';
// Strategy-level tests for strategies/ado.js — the members called directly with
// a hand-rolled adapter (the spine, wording and request order are pinned
// end to end by create-cases.golden.test.js).
// Run: node skills/test-design/scripts/strategies/ado.test.js
const assert = require('node:assert');
const ado = require('./ado.js');
const { buildStepsXml, TESTED_BY_LINK } = require('../create-cases.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const adapter = (over = {}) => ({
  name: 'ado',
  config: { base: 'https://dev.azure.com/exampleorg', project: 'Sample Project', assignees: ['qa@example.com'] },
  capabilities: { validateOnly: false },
  getWorkItem: async (id) => ({ id, fields: { 'System.WorkItemType': 'User Story', 'System.Title': 'T', 'System.IterationPath': 'P\\S1', 'System.AreaPath': 'P\\A' }, relations: [] }),
  findByTitle: async () => [],
  listFields: async () => [{ referenceName: 'Microsoft.VSTS.TCM.Steps' }],
  createWorkItem: async (type, payload, opts) => (opts.execute ? { id: 9001, url: 'https://x/9001' } : { method: 'POST', url: 'https://x/create', body: payload }),
  ...over,
});
const SPEC = { storyId: 7, cases: [{ title: 'one', steps: [{ type: 'action', text: 'a & b' }, { type: 'validate', text: 'c', expected: 'd' }] }] };

(async () => {
  await test('the spine re-exports the strategy\'s builder and link constant (byte-equal)', async () => {
    assert.strictEqual(buildStepsXml, ado.buildStepsXml);
    assert.strictEqual(TESTED_BY_LINK, ado.TESTED_BY_LINK);
    assert.strictEqual(ado.provider, 'ado');
  });

  await test('buildStepsXml round-trip anchor: & < > escaped, ids 2.., last = highest', async () => {
    const xml = buildStepsXml([{ type: 'action', text: 'a & b < c > d' }, { type: 'validate', text: 'x', expected: 'y' }]);
    assert.ok(xml.startsWith('<steps id="0" last="3">'));
    assert.ok(xml.includes('a &amp; b &lt; c &gt; d'));
  });

  await test('readStory: a non-User-Story is exit 1 naming the type; a story carries relations', async () => {
    const bad = await ado.readStory(adapter({ getWorkItem: async () => ({ id: 1, fields: { 'System.WorkItemType': 'Bug' } }) }), 1);
    assert.strictEqual(bad.code, 1);
    assert.match(bad.out.error.message, /"Bug", not a User Story/);
    const ok = await ado.readStory(adapter(), 7);
    assert.strictEqual(ok.code, 0);
    assert.deepStrictEqual(ok.out.story.relations, []);
    assert.ok(ok.out.story.url.endsWith('/_workitems/edit/7'));
  });

  await test('validate returns every contract key; ctx.storyRef is the spec storyId; zero writes', async () => {
    const writes = [];
    const a = adapter({ createWorkItem: async (...x) => { writes.push(x); return {}; } });
    const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'agentex-adotest-'));
    const v = await ado.validate(a, SPEC, {}, dir);
    for (const k of ['blocked', 'validation', 'cacheInfo', 'cacheStale', 'ctx']) assert.ok(k in v, k);
    assert.deepStrictEqual(v.blocked, []);
    assert.strictEqual(v.ctx.storyRef, 7);
    assert.strictEqual(v.cacheStale, false);
    assert.strictEqual(writes.length, 0);
  });

  await test('plan describes with the Tested-By link inline; intents push {id,url,title} into created', async () => {
    const a = adapter();
    const ctx = { perCase: [{ stepsXml: '<steps/>' }], fieldsFor: (c, x) => ({ t: c.title, x }), storyRef: 7 };
    const plan = await ado.plan(a, SPEC, ctx);
    assert.strictEqual(plan[0].step, 'create-test-case');
    assert.match(plan[0].describe, /TestedBy-Reverse -> story #7 inline/);
    const created = [];
    const [intent] = ado.intents(a, SPEC, ctx, created);
    assert.strictEqual(intent.step, 'create-test-case');
    await intent.run();
    assert.deepStrictEqual(created, [{ id: 9001, url: 'https://x/9001', title: 'one' }]);
  });

  await test('listCases: reads only the Tested-By-Forward targets, restores them in relation order, notes an unparsable Steps value', async () => {
    const asked = [];
    const a = adapter({
      getWorkItem: async (id) => ({ id, fields: { 'System.Title': 'Story' }, relations: [
        { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://dev.azure.com/o/_apis/wit/workItems/21' },
        { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://dev.azure.com/o/_apis/wit/workItems/99' },
        { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://dev.azure.com/o/_apis/wit/workItems/22' },
      ] }),
      getWorkItems: async (ids, o) => { asked.push([ids, o.fields]); return { items: ids.map((id) => ({ id, fields: { 'System.Title': `c${id}`, 'Microsoft.VSTS.TCM.Steps': id === 21 ? buildStepsXml([{ type: 'action', text: 'x' }]) : '<nope/>' } })), missing: [] }; },
    });
    const r = await ado.listCases(a, 7, {});
    assert.deepStrictEqual(asked[0][0], [21, 22]);
    assert.deepStrictEqual(r.cases.map((c) => c.id), [21, 22]);
    assert.deepStrictEqual(r.cases[0].steps, [{ type: 'action', text: 'x' }]);
    assert.strictEqual(r.cases[1].steps, null);
    assert.ok(r.cases[1].stepsNote);
    assert.strictEqual(r.story.title, 'Story');
  });

  await test('parseStepsXml: a literal tag-like text written by this script survives; entities decode once', async () => {
    const steps = [{ type: 'action', text: 'type <b> then &amp; literally' }];
    assert.deepStrictEqual(ado.parseStepsXml(buildStepsXml(steps)), steps);
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
