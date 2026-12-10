'use strict';
// Tests for scripts/dev/release-label.js — the PR template's release box → one label.
// Run: node scripts/dev/release-label.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { decide, retick } = require('./release-label.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'pull_request_template.md'), 'utf8');
const tick = (label) => TEMPLATE.replace(`- [ ] \`${label}\``, `- [x] \`${label}\``);

test('the template lists the four release boxes, none ticked', () => {
  for (const l of ['release:none', 'release:patch', 'release:minor', 'release:major']) assert.ok(TEMPLATE.includes(`- [ ] \`${l}\``), l);
  assert.strictEqual(decide({ body: TEMPLATE }).ok, false);
});

test('one ticked box → that label is added, other release labels removed, other labels kept', () => {
  assert.deepStrictEqual(decide({ body: tick('release:minor'), labels: ['bug', 'release:patch'] }),
    { ok: true, label: 'release:minor', source: 'template', add: ['release:minor'], remove: ['release:patch'], body: null });
});

test('the ticked label already set → nothing to change', () => {
  assert.deepStrictEqual(decide({ body: tick('release:none'), labels: ['release:none'] }),
    { ok: true, label: 'release:none', source: 'template', add: [], remove: [], body: null });
});

test('a capital X counts as a tick', () => {
  assert.strictEqual(decide({ body: TEMPLATE.replace('- [ ] `release:patch`', '- [X] `release:patch`') }).label, 'release:patch');
});

test('two ticked boxes fail, whatever the labels', () => {
  const r = decide({ body: tick('release:minor').replace('- [ ] `release:major`', '- [x] `release:major`'), labels: ['release:minor'] });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /2 release boxes/);
});

test('no tick: exactly one release label passes and its box gets ticked; none or two fail', () => {
  assert.deepStrictEqual(decide({ body: TEMPLATE, labels: ['release:major'] }),
    { ok: true, label: 'release:major', source: 'label', add: [], remove: [], body: tick('release:major') });
  assert.match(decide({ body: '', labels: [] }).error, /no release box ticked and no release label/);
  assert.match(decide({ body: null, labels: ['release:none', 'release:patch'] }).error, /2 release labels/);
});

test('#45: box on release:none, release:minor added by hand → the label wins, the box follows', () => {
  assert.deepStrictEqual(decide({ event: 'labeled', eventLabel: 'release:minor', body: tick('release:none'), labels: ['release:none', 'release:minor'] }),
    { ok: true, label: 'release:minor', source: 'label', add: [], remove: ['release:none'], body: tick('release:minor') });
});

test('a non-release label added → the box still decides', () => {
  const r = decide({ event: 'labeled', eventLabel: 'bug', body: tick('release:patch'), labels: ['bug'] });
  assert.deepStrictEqual([r.label, r.source, r.add, r.body], ['release:patch', 'template', ['release:patch'], null]);
});

test('a release label removed by hand: one left → it wins and the box follows; none left → boxes unticked, fail', () => {
  const left = decide({ event: 'unlabeled', eventLabel: 'release:minor', body: tick('release:minor'), labels: ['release:patch'] });
  assert.deepStrictEqual([left.ok, left.label, left.body], [true, 'release:patch', tick('release:patch')]);
  const none = decide({ event: 'unlabeled', eventLabel: 'release:minor', body: tick('release:minor'), labels: [] });
  assert.strictEqual(none.ok, false);
  assert.match(none.error, /release:minor was removed/);
  assert.strictEqual(none.body, TEMPLATE);
});

test('the box changed in the description (edited) → the box wins over the old label', () => {
  const r = decide({ event: 'edited', body: tick('release:major'), labels: ['release:minor'] });
  assert.deepStrictEqual([r.label, r.add, r.remove, r.body], ['release:major', ['release:major'], ['release:minor'], null]);
});

test('retick: a body without the list is left alone', () => {
  assert.strictEqual(retick('no boxes here', 'release:minor'), null);
  assert.deepStrictEqual(decide({ event: 'labeled', eventLabel: 'release:patch', body: 'plain', labels: ['release:patch'] }).body, null);
});

test('CLI: env in, one JSON line out, exit 1 on failure', () => {
  const run = (env) => spawnSync(process.execPath, [path.join(__dirname, 'release-label.js')], { encoding: 'utf8', env: { ...process.env, ...env } });
  const ok = run({ PR_BODY: tick('release:patch'), LABELS: '["release:none"]' });
  assert.strictEqual(ok.status, 0);
  assert.deepStrictEqual(JSON.parse(ok.stdout), { ok: true, label: 'release:patch', source: 'template', add: ['release:patch'], remove: ['release:none'], body: null });
  const bad = run({ PR_BODY: '', LABELS: 'not json' });
  assert.strictEqual(bad.status, 1);
  assert.strictEqual(JSON.parse(bad.stdout).ok, false);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
