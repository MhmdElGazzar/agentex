'use strict';
// Tests for the registry module itself (strategies/index.js). The refusal paths through the
// spine are in registry.test.js. Run: node skills/bug-report-azure/scripts/strategies/index.test.js
const assert = require('node:assert');
const { REQUIRED_MEMBERS, createRegistry, defaultRegistry } = require('./index.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

test('defaultRegistry registers ado and jira, each under its own key', () => {
  assert.deepStrictEqual(defaultRegistry.providers(), ['ado', 'jira']);
  for (const p of defaultRegistry.providers()) assert.strictEqual(defaultRegistry.get(p).provider, p);
});

test('every required member is present on every registered strategy', () => {
  for (const p of defaultRegistry.providers()) {
    for (const m of REQUIRED_MEMBERS) assert.ok(m in defaultRegistry.get(p), `${p}.${m}`);
  }
});

test('get(unregistered) refuses with exit 2 naming the provider', () => {
  let e;
  try { createRegistry({}).get('jira'); } catch (err) { e = err; }
  assert.strictEqual(e.exitCode, 2);
  assert.match(e.message, /bug-filing strategy is registered for tracker provider 'jira'/);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
