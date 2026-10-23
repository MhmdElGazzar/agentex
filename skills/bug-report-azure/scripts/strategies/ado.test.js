'use strict';
// Unit tests for the pure members of the ADO bug-filing strategy; the flow is covered by
// bug-report.test.js, the goldens and conformance.test.js. Run: node skills/bug-report-azure/scripts/strategies/ado.test.js
const assert = require('node:assert');
const ado = require('./ado.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

test('parent references are positive integers; sameRef compares them numerically', () => {
  assert.strictEqual(ado.parseParentRef('321'), 321);
  assert.strictEqual(ado.parseParentRef('PROJ-1'), null);
  assert.strictEqual(ado.sameRef('321', 321), true);
  assert.strictEqual(ado.sameRef(null, null), false);
});

test('sanitize keeps routes and field references away from the agent', () => {
  const text = ado.sanitize('PATCH https://dev.azure.com/o/_apis/wit failed on System.Title');
  assert.ok(!/_apis|System\.|https:/.test(text), text);
  assert.strictEqual(ado.fieldName('Microsoft.VSTS.Common.Severity'), 'severity');
});

test('the plan and review kinds stay agentex.azure-bug-*', () => {
  assert.strictEqual(ado.kinds.plan, 'agentex.azure-bug-plan');
  assert.strictEqual(ado.kinds.review, 'agentex.azure-bug-duplicate-review');
});

test('screen refuses nothing: Azure has test plans', () => {
  assert.strictEqual(ado.testCase.screen({ testCase: { action: 'fail-existing' } }), null);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
