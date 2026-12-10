'use strict';
// Tests for scripts/dev/release-label.js — the PR template's release box → one label.
// Run: node scripts/dev/release-label.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { decide, retick, verify } = require('./release-label.js');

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

test('#46 replay: a queued run reads the PR after the first run set release:patch → nothing to change', () => {
  // The first run moved the tick and the label to patch; the later runs read that live state.
  for (const event of ['edited', 'synchronize', 'labeled']) {
    const r = decide({ event, eventLabel: event === 'labeled' ? 'release:minor' : '', body: tick('release:patch'), labels: ['release:patch'] });
    assert.deepStrictEqual([r.ok, r.label, r.add, r.remove, r.body], [true, 'release:patch', [], [], null], event);
  }
});

test('a labeled event whose label is gone by now does not win; an unlabeled one that is back does not either', () => {
  const gone = decide({ event: 'labeled', eventLabel: 'release:minor', body: tick('release:patch'), labels: ['release:patch'] });
  assert.strictEqual(gone.label, 'release:patch');
  const back = decide({ event: 'unlabeled', eventLabel: 'release:minor', body: tick('release:minor'), labels: ['release:minor'] });
  assert.deepStrictEqual([back.ok, back.label, back.body], [true, 'release:minor', null]);
});

test('verify: one label and its box pass; no label, two labels, or a box on another label fail', () => {
  assert.deepStrictEqual(verify({ body: tick('release:patch'), labels: ['bug', 'release:patch'] }), { ok: true, label: 'release:patch' });
  assert.deepStrictEqual(verify({ body: 'no list', labels: ['release:none'] }), { ok: true, label: 'release:none' });
  assert.match(verify({ body: tick('release:patch'), labels: [] }).error, /no release label/);
  assert.match(verify({ body: tick('release:patch'), labels: ['release:patch', 'release:minor'] }).error, /2 release labels/);
  assert.match(verify({ body: tick('release:minor'), labels: ['release:patch'] }).error, /label is release:patch but the ticked box is release:minor/);
  assert.match(verify({ body: TEMPLATE, labels: ['release:patch'] }).error, /ticked box is none/);
});

test('CLI --pr: reads gh pr view JSON (labels as objects); --verify uses it too', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'agentex-release-label-'));
  try {
    const file = path.join(dir, 'pr.json');
    fs.writeFileSync(file, JSON.stringify({ body: tick('release:minor'), labels: [{ name: 'release:minor' }, { name: 'bug' }] }));
    const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'release-label.js'), ...args], { encoding: 'utf8', env: { ...process.env, EVENT: 'edited', EVENT_LABEL: '', LABELS: '[]', PR_BODY: '' } });
    const d = run('--pr', file);
    assert.strictEqual(d.status, 0);
    assert.deepStrictEqual(JSON.parse(d.stdout), { ok: true, label: 'release:minor', source: 'template', add: [], remove: [], body: null });
    const v = run('--verify', '--pr', file);
    assert.deepStrictEqual([v.status, JSON.parse(v.stdout)], [0, { ok: true, label: 'release:minor' }]);
    assert.strictEqual(run('--pr').status, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('#47 replay: none then patch added 2 s apart; the run for none sees both → patch, the one added last', () => {
  const both = { body: tick('release:minor'), labels: ['release:minor', 'release:none', 'release:patch'], added: ['release:patch', 'release:minor', 'release:none', 'release:patch'] };
  const first = decide({ event: 'labeled', eventLabel: 'release:none', ...both });
  assert.deepStrictEqual([first.label, first.remove.sort(), first.body], ['release:patch', ['release:minor', 'release:none'], tick('release:patch')]);
  // The queued run for patch then reads the state the first one left.
  const second = decide({ event: 'labeled', eventLabel: 'release:patch', body: tick('release:patch'), labels: ['release:patch'], added: both.added });
  assert.deepStrictEqual([second.label, second.remove, second.body], ['release:patch', [], null]);
});

test('newest: with no event order the event\'s own label breaks the tie; unlabeled leaves the newest of the rest', () => {
  assert.strictEqual(decide({ event: 'labeled', eventLabel: 'release:major', labels: ['release:none', 'release:major'] }).label, 'release:major');
  const r = decide({ event: 'unlabeled', eventLabel: 'release:major', labels: ['release:none', 'release:patch'], added: ['release:patch', 'release:none', 'release:major'] });
  assert.strictEqual(r.label, 'release:none');
});

test('CLI --added: one label per line, oldest first', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'agentex-release-label-'));
  try {
    fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({ body: '', labels: [{ name: 'release:none' }, { name: 'release:patch' }] }));
    fs.writeFileSync(path.join(dir, 'added.txt'), 'bug\nrelease:none\nrelease:patch\n');
    const r = spawnSync(process.execPath, [path.join(__dirname, 'release-label.js'), '--pr', path.join(dir, 'pr.json'), '--added', path.join(dir, 'added.txt')],
      { encoding: 'utf8', env: { ...process.env, EVENT: 'labeled', EVENT_LABEL: 'release:none' } });
    assert.strictEqual(r.status, 0);
    assert.deepStrictEqual(JSON.parse(r.stdout), { ok: true, label: 'release:patch', source: 'label', add: [], remove: ['release:none'], body: null });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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
