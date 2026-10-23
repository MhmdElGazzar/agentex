'use strict';
// Tests for the provider-neutral intent contract helpers.
// Run: node skills/bug-report-azure/scripts/intent-contract.test.js
const assert = require('node:assert');
const path = require('node:path');
const c = require('./intent-contract.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

test('positiveId accepts positive integers only', () => {
  assert.strictEqual(c.positiveId('12'), 12);
  for (const v of [0, -1, 1.5, 'x', null, undefined]) assert.strictEqual(c.positiveId(v), null, String(v));
});

test('the scaffold section nulls scalars, empties arrays and falses flags', () => {
  const s = c.buildScaffoldSection(c.RAW_INTENT_CONTRACT.evidence.scaffold);
  assert.deepStrictEqual(s, { attach: [], reject: [], waiveScreenshots: false, allowInvalid: false });
});

test('normalizeEvidence resolves paths and refuses an image both attached and rejected', () => {
  const blocked = [];
  const e = c.normalizeEvidence({ evidence: { attach: ['a.png'], reject: [{ file: 'a.png', reason: 'x' }] } }, blocked, '/work');
  assert.deepStrictEqual(e.attach, [path.resolve('/work', 'a.png')]);
  assert.strictEqual(blocked[0].reason, 'evidence-conflict');
});

test('semanticCreated drops urls the tracker filter rejects', () => {
  const out = c.semanticCreated({ bugId: 1, url: 'rest', attachments: [{ url: 'web' }] }, (u) => (u === 'web' ? u : null));
  assert.deepStrictEqual(out, { bugId: 1, attachments: [{ url: 'web' }] });
});

test('notAttempted marks every planned write', () => {
  assert.deepStrictEqual(c.notAttempted([{ step: 'a' }], 'why'), [{ step: 'a', status: 'not-attempted', reason: 'why' }]);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
