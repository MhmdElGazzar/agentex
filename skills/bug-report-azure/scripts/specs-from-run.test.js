'use strict';
// Tests for specs-from-run.js — offline, temp folders only.
// Run: node skills/bug-report-azure/scripts/specs-from-run.test.js
//
// Coverage per docs/contributing/testing.md:
//   success : one spec per requested defect (and "all"), fields copied, evidence
//             resolved against the run root, nothing guessed, source recorded
//   BLOCKED : missing args, unreadable run-summary, unknown defect ids,
//             incomplete defects listed (never filled in)
//   contract: one JSON line from the CLI, no network, no tracker
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, formatTimestamp } = require('./specs-from-run.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

function runDir(defects, runExtra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-sfr-'));
  fs.writeFileSync(path.join(dir, 'run-summary.json'), JSON.stringify({
    schemaVersion: 2, title: 'Sample run', date: '2026-01-01',
    run: {
      startedAt: '2026-01-01T13:05:00Z', environment: 'qc', targetUrl: 'https://app.example.com/',
      tools: { 'playwright-cli': { ok: true, version: '0.1.25' } }, ...runExtra,
    },
    summary: {}, testCases: [], defects,
  }));
  return dir;
}
const D2 = {
  id: 2, title: 'Checkout: Last Name overwrites First Name', severity: 'Critical',
  steps: ['Open checkout', 'Type in Last Name'], expected: 'Fields keep their values', actual: 'First Name changes',
  evidence: ['bugs/screenshots/a.png', 'bugs/screenshots/b.png'],
};
const D3 = { id: 3, title: 'Sort has no effect', severity: 'Medium', steps: ['Choose Z to A'], expected: 'Reversed list', actual: 'Unchanged list', evidence: [] };

test('one spec per requested defect, fields copied, evidence resolved against the run root, nothing guessed', () => {
  const dir = runDir([D2, D3]);
  const { code, out } = run(['--run-dir', dir, '--defects', '2', '--parent', 'PROJ-9']);
  assert.strictEqual(code, 0, JSON.stringify(out));
  assert.strictEqual(out.specs.length, 1);
  assert.strictEqual(out.outDir, path.join(dir, 'bugs', 'specs'));
  const spec = JSON.parse(fs.readFileSync(out.specs[0].file, 'utf8'));
  assert.strictEqual(spec.title, D2.title);
  assert.deepStrictEqual(spec.steps, D2.steps);
  assert.strictEqual(spec.expected, D2.expected);
  assert.strictEqual(spec.actual, D2.actual);
  assert.strictEqual(spec.parentStoryId, 'PROJ-9');
  assert.deepStrictEqual(spec.attachments, [path.join(dir, 'bugs/screenshots/a.png'), path.join(dir, 'bugs/screenshots/b.png')]);
  assert.strictEqual(spec.environment, 'qc (https://app.example.com/)');
  assert.strictEqual(spec.testConfig, 'Chromium via playwright-cli 0.1.25');
  assert.strictEqual(spec.runSeverity, 'Critical');
  assert.deepStrictEqual(spec.source, { runDir: dir, defectId: 2 });
  for (const k of ['severity', 'priority', 'assignedTo']) assert.ok(!(k in spec), `${k} is never guessed`);
});

test('"all" builds every defect; --out is honoured', () => {
  const dir = runDir([D2, D3]);
  const out2 = path.join(dir, 'elsewhere');
  const { code, out } = run(['--run-dir', dir, '--defects', 'all', '--out', out2]);
  assert.strictEqual(code, 0, JSON.stringify(out));
  assert.deepStrictEqual(out.specs.map((s) => s.id), [2, 3]);
  assert.ok(out.specs.every((s) => s.file.startsWith(out2)));
  assert.ok(!('parentStoryId' in JSON.parse(fs.readFileSync(out.specs[0].file, 'utf8'))), 'no parent unless passed');
});

test('an unknown defect id blocks and lists the run\'s real defects', () => {
  const dir = runDir([D2, D3]);
  const { code, out } = run(['--run-dir', dir, '--defects', '2,9']);
  assert.strictEqual(code, 2);
  assert.match(out.error.message, /9/);
  assert.deepStrictEqual(out.available.map((a) => a.id), [2, 3]);
});

test('an incomplete defect is skipped with the missing fields — never filled in', () => {
  const dir = runDir([D2, { id: 4, title: 'No steps', severity: 'Low', expected: 'x' }]);
  const { code, out } = run(['--run-dir', dir, '--defects', 'all']);
  assert.strictEqual(code, 2);
  assert.strictEqual(out.specs.length, 1, 'the complete one is still built');
  assert.deepStrictEqual(out.skipped[0].missing, ['steps', 'actual']);
});

test('missing args, no run-summary, or no defects block with exit 2', () => {
  assert.strictEqual(run([]).code, 2);
  assert.strictEqual(run(['--run-dir', os.tmpdir()]).code, 2);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-sfr-'));
  assert.match(run(['--run-dir', empty, '--defects', 'all']).out.error.message, /could not read/);
  assert.match(run(['--run-dir', runDir([]), '--defects', 'all']).out.error.message, /no defects/);
});

test('no tools or environment recorded: those keys are left out, not invented', () => {
  const dir = runDir([D3], { tools: undefined, environment: undefined, targetUrl: undefined, startedAt: undefined });
  const spec = JSON.parse(fs.readFileSync(run(['--run-dir', dir, '--defects', '3']).out.specs[0].file, 'utf8'));
  for (const k of ['testConfig', 'environment', 'timestamp']) assert.ok(!(k in spec), k);
});

test('formatTimestamp gives the repro header shape', () => {
  const s = formatTimestamp('2026-01-01T13:05:00');
  assert.strictEqual(s, '1/1/2026 1:05 PM');
  assert.strictEqual(formatTimestamp('not a date'), null);
});

test('CLI prints exactly one JSON line', () => {
  const dir = runDir([D2]);
  const r = spawnSync(process.execPath, [path.join(__dirname, 'specs-from-run.js'), '--run-dir', dir, '--defects', '2'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.strictEqual(lines.length, 1);
  assert.strictEqual(JSON.parse(lines[0]).ok, true);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
