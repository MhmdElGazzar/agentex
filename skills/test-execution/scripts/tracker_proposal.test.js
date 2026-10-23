'use strict';
// Tests for tracker_proposal.js — outcome map, per-story hours split, refusals.
// Run: node skills/test-execution/scripts/tracker_proposal.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'tracker_proposal.js');
let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}
const dirs = [];
function project(specs, summary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-trkprop-'));
  dirs.push(dir);
  for (const [rel, body] of Object.entries(specs)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  fs.mkdirSync(path.join(dir, 'executions', 'r1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'executions', 'r1', 'run-summary.json'), JSON.stringify(summary));
  return dir;
}
function run(dir) {
  const p = spawnSync(process.execPath, [SCRIPT, '--summary', 'executions/r1/run-summary.json'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(p.stdout.trim().split('\n').length, 1, 'one JSON line');
  return { status: p.status, out: JSON.parse(p.stdout) };
}
const tc = (name, spec, status, durationMs, caseIds) => ({ name, spec, status, durationMs, ...(caseIds ? { caseIds } : {}), steps: [] });
const sum = (durationMs, testCases) => ({ schemaVersion: 2, title: 't', date: 'd', run: { durationMs, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-02T00:00:00Z', mode: 'sequential' }, summary: {}, testCases });
const SPEC_A = '# A\nStory: 100\n## S\nTestCase: 1, 2\nTestCase: 3\n';
const SPEC_B = '# B\nStory: 200\n## S\nTestCase: 9\n';

test('outcome map: passed/warning → Passed, failed → Failed, blocked → Blocked, na → NotApplicable', () => {
  const dir = project({ 'a.md': '# A\nStory: 100\n## S\nTestCase: 1, 2, 3, 4, 5\n' }, sum(1000, [
    tc('s1', 'a.md', 'passed', 100, ['1']), tc('s2', 'a.md', 'warning', 100, ['2']), tc('s3', 'a.md', 'failed', 100, ['3']),
    tc('s4', 'a.md', 'blocked', 100, ['4']), tc('s5', 'a.md', 'na', 0, ['5'])]));
  const { status, out } = run(dir);
  assert.strictEqual(status, 0);
  assert.strictEqual(out.ok, true);
  const rec = Object.fromEntries(out.stories[0].records.map((r) => [r.caseId, r.outcome]));
  assert.deepStrictEqual(rec, { 1: 'Passed', 2: 'Passed', 3: 'Failed', 4: 'Blocked', 5: 'NotApplicable' });
  assert.strictEqual(out.stories[0].story, '100');
});

test('flaky, notrun and viewMismatch get no outcome and are listed', () => {
  const dir = project({ 'a.md': SPEC_A }, sum(1000, [
    tc('f', 'a.md', 'flaky', 100, ['1']), tc('n', 'a.md', 'notrun', undefined, ['2']), tc('v', 'a.md', 'viewMismatch', 100, ['3'])]));
  const { out } = run(dir);
  assert.deepStrictEqual(out.stories[0].records, []);
  assert.deepStrictEqual(out.stories[0].notRecorded.map((x) => [x.scenario, x.status]), [['f', 'flaky'], ['n', 'notrun'], ['v', 'viewMismatch']]);
});

test('several scenarios on one case: Failed beats unsettled beats Blocked beats Passed', () => {
  const spec = '# A\nStory: 100\n## S\nTestCase: 1, 2, 3, 4\n';
  const dir = project({ 'a.md': spec }, sum(1000, [
    tc('a1', 'a.md', 'passed', 10, ['1']), tc('a2', 'a.md', 'failed', 10, ['1']), tc('a3', 'a.md', 'flaky', 10, ['1']),
    tc('b1', 'a.md', 'passed', 10, ['2']), tc('b2', 'a.md', 'flaky', 10, ['2']), tc('b3', 'a.md', 'blocked', 10, ['2']),
    tc('c1', 'a.md', 'passed', 10, ['3']), tc('c2', 'a.md', 'blocked', 10, ['3']),
    tc('d1', 'a.md', 'passed', 10, ['4']), tc('d2', 'a.md', 'warning', 10, ['4'])]));
  const { out } = run(dir);
  const rec = Object.fromEntries(out.stories[0].records.map((r) => [r.caseId, r]));
  assert.strictEqual(rec[1].outcome, 'Failed');
  assert.strictEqual(rec[2], undefined, 'unsettled → no outcome');
  assert.ok(out.stories[0].notRecorded.some((x) => x.scenario === 'b2'));
  assert.strictEqual(rec[3].outcome, 'Blocked');
  assert.strictEqual(rec[4].outcome, 'Passed');
  assert.deepStrictEqual(rec[4].scenarios, ['d1', 'd2']);
});

test('scenarios without caseIds are listed as unmapped', () => {
  const dir = project({ 'a.md': SPEC_A }, sum(1000, [tc('mapped', 'a.md', 'passed', 100, ['1']), tc('loose', 'a.md', 'passed', 100)]));
  const { out } = run(dir);
  assert.deepStrictEqual(out.stories[0].unmapped.map((x) => x.scenario), ['loose']);
  assert.deepStrictEqual(out.stories[0].records.map((r) => r.caseId), ['1']);
});

test('run.durationMs is split in proportion to scenario durationMs; the parts sum exactly, hours rounded to 2 decimals', () => {
  const dir = project({ 'a.md': SPEC_A, 'b.md': SPEC_B, 'c.md': '# C\n## S\n' }, sum(10000, [
    tc('a1', 'a.md', 'passed', 100, ['1']), tc('a2', 'a.md', 'passed', 200, ['2']),
    tc('b1', 'b.md', 'passed', 300, ['9']), tc('x', 'c.md', 'passed', 100)]));
  const { out } = run(dir);
  const total = out.stories.reduce((n, s) => n + s.shareMs, 0) + out.unattributedMs;
  assert.strictEqual(total, 10000);
  assert.strictEqual(out.runDurationMs, 10000);
  const by = Object.fromEntries(out.stories.map((s) => [s.story, s]));
  assert.ok(Math.abs(by[100].shareMs - 10000 * 300 / 700) <= 1);
  assert.ok(Math.abs(by[200].shareMs - 10000 * 300 / 700) <= 1);
  assert.ok(Math.abs(out.unattributedMs - 10000 * 100 / 700) <= 1);
  for (const s of out.stories) assert.strictEqual(s.hours, Math.round(s.shareMs / 3600000 * 100) / 100);
});

test('hours come from run.durationMs, never endedAt − startedAt', () => {
  const dir = project({ 'a.md': SPEC_A }, sum(3600000, [tc('a1', 'a.md', 'passed', 500, ['1'])]));
  const { out } = run(dir);
  assert.strictEqual(out.stories[0].shareMs, 3600000);
  assert.strictEqual(out.stories[0].hours, 1);
  assert.strictEqual(out.unattributedMs, 0);
});

test('two specs on one story merge into one story entry; an invalid Story is listed and unattributed', () => {
  const dir = project({ 'a.md': SPEC_A, 'a2.md': '# A2\nStory: 100\n## S\nTestCase: 7\n', 'bad.md': '# B\nStory: 1, 2\n## S\nTestCase: 5\n' }, sum(900, [
    tc('a1', 'a.md', 'passed', 100, ['1']), tc('a2', 'a2.md', 'passed', 100, ['7']), tc('bad', 'bad.md', 'passed', 100, ['5'])]));
  const { status, out } = run(dir);
  assert.strictEqual(status, 0);
  assert.strictEqual(out.stories.length, 1);
  assert.deepStrictEqual(out.stories[0].specs, ['a.md', 'a2.md']);
  assert.strictEqual(out.stories[0].shareMs, 600);
  assert.strictEqual(out.unattributedMs, 300);
  assert.strictEqual(out.invalid[0].spec, 'bad.md');
  assert.strictEqual(out.invalid[0].field, 'Story');
});

test('exit 2, nothing proposed: a scenario names a caseId its spec does not declare', () => {
  const dir = project({ 'a.md': SPEC_A }, sum(100, [tc('s', 'a.md', 'passed', 10, ['999'])]));
  const { status, out } = run(dir);
  assert.strictEqual(status, 2);
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /999/);
  assert.strictEqual(out.stories, undefined);
});

test('exit 2: schemaVersion is not 2, or the summary is missing / not JSON', () => {
  let dir = project({ 'a.md': SPEC_A }, { ...sum(100, []), schemaVersion: 1 });
  assert.strictEqual(run(dir).status, 2);
  dir = project({ 'a.md': SPEC_A }, sum(100, []));
  fs.writeFileSync(path.join(dir, 'executions', 'r1', 'run-summary.json'), '{nope');
  assert.strictEqual(run(dir).status, 2);
  fs.rmSync(path.join(dir, 'executions', 'r1', 'run-summary.json'));
  assert.strictEqual(run(dir).status, 2);
  const p = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(p.status, 2);
});

test('exit 2: a spec a scenario points at is missing or unreadable', () => {
  const dir = project({ 'a.md': SPEC_A }, sum(100, [tc('s', 'gone.md', 'passed', 10, ['1'])]));
  const { status, out } = run(dir);
  assert.strictEqual(status, 2);
  assert.match(out.error, /gone\.md/);
});

test('the script opens no network connection (no net/http/https/dns/tls requires)', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(!/require\(['"](?:node:)?(?:net|http|https|http2|dns|tls|dgram|child_process)['"]\)/.test(src));
  assert.ok(!/\bfetch\s*\(/.test(src));
});

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
