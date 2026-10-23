'use strict';
// Unit tests for the pure members of the Jira bug-filing strategy; the flow is covered by
// bug-report.jira.test.js and conformance.test.js. Run: node skills/bug-report-azure/scripts/strategies/jira.test.js
const assert = require('node:assert');
const jira = require('./jira.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

test('parent references are issue keys, upper-cased; sameRef compares them', () => {
  assert.strictEqual(jira.parseParentRef(' proj-12 '), 'PROJ-12');
  assert.strictEqual(jira.parseParentRef('321'), null);
  assert.strictEqual(jira.sameRef('proj-1', 'PROJ-1'), true);
  assert.strictEqual(jira.sameRef('PROJ-1', 'PROJ-2'), false);
});

test('sanitize hides REST routes and custom field ids', () => {
  const text = jira.sanitize('POST https://example.atlassian.net/rest/api/3/issue failed: customfield_10040 is required');
  assert.ok(!/rest\/api|customfield_|https:/.test(text), text);
  assert.strictEqual(jira.agentUrl('https://example.atlassian.net/rest/api/3/issue/1'), null);
  assert.strictEqual(jira.agentUrl('https://example.atlassian.net/browse/PROJ-1'), 'https://example.atlassian.net/browse/PROJ-1');
});

test('screen refuses a test-case action other than none, naming testPlans and testRuns', () => {
  assert.strictEqual(jira.testCase.screen({ testCase: { action: 'skip' } }), null);
  assert.strictEqual(jira.testCase.screen({}), null);
  const blocked = jira.testCase.screen({ testCase: { action: 'create-new' } });
  assert.deepStrictEqual(blocked[0].flags, ['testPlans', 'testRuns']);
});

test('the scaffold carries linkType after the parent and omits the ADO-only keys', () => {
  const t = jira.intentScaffold({ adapter: { config: { storyType: 'Story' } }, parent: { id: 'PROJ-1', type: 'Story' } });
  const keys = Object.keys(t);
  assert.strictEqual(keys[keys.indexOf('parentStoryId') + 1], 'linkType');
  assert.ok(!keys.includes('bugCategory') && !keys.includes('valueArea'));
  assert.strictEqual(t.parentStoryId, 'PROJ-1');
});

test('the semantic plan words create, attach and link', () => {
  const spec = { title: 'T', parentStoryId: 'PROJ-1', linkType: 'Relates', attachments: ['/x/a.png'] };
  const plan = jira.semanticBugPlan([{ step: 'create-bug' }, { step: 'upload-attachment' }, { step: 'link-story' }], spec);
  assert.deepStrictEqual(plan.map((p) => p.effect), ['Create Bug “T”', 'Attach evidence a.png to the new Bug', 'Link the Bug to story PROJ-1 (Relates)']);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
