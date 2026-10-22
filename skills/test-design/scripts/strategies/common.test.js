'use strict';
// Tests for strategies/common.js — the step-structure check both strategies share.
// Run: node skills/test-design/scripts/strategies/common.test.js
const assert = require('node:assert');
const { stepsShapeOk } = require('./common.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

test('a well-formed case passes and adds no finding', () => {
  const blocked = [];
  assert.strictEqual(stepsShapeOk({ title: 't', steps: [{ type: 'action', text: 'a' }, { type: 'validate', text: 'b', expected: 'c' }] }, blocked), true);
  assert.deepStrictEqual(blocked, []);
});

test('missing or empty steps is one bad-steps finding naming the title', () => {
  for (const c of [{ title: 't' }, { title: 't', steps: [] }, { title: 't', steps: 'x' }]) {
    const blocked = [];
    assert.strictEqual(stepsShapeOk(c, blocked), false);
    assert.deepStrictEqual(blocked.map((b) => b.reason), ['bad-steps']);
    assert.match(blocked[0].message, /"t": steps must be a non-empty array/);
  }
});

test('every finding is reported at once: bad type, empty text, validate without expected', () => {
  const blocked = [];
  const ok = stepsShapeOk({ title: 't', steps: [null, { type: 'click', text: 'x' }, { type: 'action', text: ' ' }, { type: 'validate', text: 'v' }] }, blocked);
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(blocked.map((b) => b.message), [
    '"t": steps[0].type must be "action" or "validate"',
    '"t": steps[1].type must be "action" or "validate"',
    '"t": steps[2] has no text',
    '"t": steps[3] is a validate step with no expected result',
  ]);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
