'use strict';
// Tests for scripts/dev/check.js — the mechanical half of /check, over a throwaway git repo
// whose affected.js and gate-plan.js are stubs that print canned JSON.
// Run: node scripts/dev/check.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { classify } = require('./check.js');

const CLI = path.join(__dirname, 'check.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const made = [];
process.on('exit', () => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

// A repo with a stub affected.js (exit code and JSON are chosen per test) and gate-plan.js.
function project({ affected = {}, affectedExit = 0, gate = {}, lint = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-check-'));
  made.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  const aff = { changed: [], tests: { total: 3, selected: [] }, evals: { total: 5, selected: [], descriptionChanged: [] }, ...affected };
  write(dir, 'scripts/dev/affected.js',
    `const run = process.argv.includes('--run');\n` +
    `if (run) { console.error('RUN OUTPUT'); process.exit(${affectedExit}); }\n` +
    `console.log(JSON.stringify(${JSON.stringify(aff)}));\n`);
  write(dir, 'scripts/release-gate/gate-plan.js',
    `console.log(JSON.stringify(${JSON.stringify({ full: false, docsOnly: false, lanes: {}, unmapped: [], ...gate })}));\n`);
  if (lint) write(dir, 'scripts/lint_plugin.js', `process.exit(${lint.exit});\n`);
  write(dir, 'README.md', 'x\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-qb', 'feature/x');
  write(dir, 'scripts/new.js', 'module.exports = 1;\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'change');
  return dir;
}
function run(dir, ...args) {
  const r = spawnSync(process.execPath, [CLI, '--root', dir, '--skip-validate', ...args], { encoding: 'utf8', cwd: dir });
  const line = r.stdout.trim().split('\n').pop();
  return { code: r.status, json: line ? JSON.parse(line) : null, err: r.stderr };
}

test('classify sorts files into script, test, prompt, docs and other buckets', () => {
  const b = classify([
    'scripts/a.js', 'scripts/a.test.js', 'skills/x/scripts/run.js', 'skills/x/SKILL.md', 'commands/c.md',
    'agents/q.md', 'references/r.md', 'docs/g.md', 'README.md', 'changelog.d/f.md', 'evals/coverage.json', 'settings.example.json',
  ]);
  assert.deepStrictEqual(b.script, ['scripts/a.js', 'skills/x/scripts/run.js']);
  assert.deepStrictEqual(b.test, ['scripts/a.test.js']);
  assert.deepStrictEqual(b.prompt, ['skills/x/SKILL.md', 'commands/c.md', 'agents/q.md', 'references/r.md']);
  assert.deepStrictEqual(b.docs, ['docs/g.md', 'README.md', 'changelog.d/f.md']);
  assert.deepStrictEqual(b.other, ['evals/coverage.json', 'settings.example.json']);
});

test('all green: ok, tests PASS, and the prompt files are listed for the model check', () => {
  const dir = project({ affected: { changed: ['scripts/new.js', 'skills/s/SKILL.md'] } });
  const r = run(dir);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.json.ok, true);
  assert.strictEqual(r.json.tests.status, 'PASS');
  assert.deepStrictEqual(r.json.needsModelCheck, ['skills/s/SKILL.md']);
  assert.deepStrictEqual(r.json.buckets.script, ['scripts/new.js']);
});

test('a failing selected test fails the check and shows the tail of the output', () => {
  const dir = project({ affectedExit: 1, affected: { changed: ['scripts/new.js'] } });
  const r = run(dir);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.json.ok, false);
  assert.strictEqual(r.json.tests.status, 'FAIL');
  assert.match(r.json.tests.tail, /RUN OUTPUT/);
});

test('lint is NOT RUN when the script is absent, and never reported as PASS', () => {
  const r = run(project());
  assert.strictEqual(r.json.lint.status, 'NOT RUN');
  assert.match(r.json.lint.reason, /absent/);
});

test('a failing lint script fails the check', () => {
  const r = run(project({ lint: { exit: 1 } }));
  assert.strictEqual(r.json.lint.status, 'FAIL');
  assert.strictEqual(r.code, 1);
});

test('lanes the gate plan turns on are listed; docs-only means none', () => {
  const lanes = { setup: { run: true, because: [] }, ui: { run: true, because: ['a'] }, api: { run: false, because: [] } };
  const r = run(project({ gate: { lanes } }));
  assert.deepStrictEqual(r.json.gate.lanes, ['setup', 'ui']);
  assert.strictEqual(r.json.gate.full, false);
});

test('selected evals come out as case names even though affected.js reports {case, because} objects', () => {
  const r = run(project({ affected: { evals: { total: 5, selected: [{ case: 'trigger-a', because: ['x'] }, { case: 'negative-b', because: ['y'] }], descriptionChanged: [] } } }));
  assert.deepStrictEqual(r.json.evals.selected, ['trigger-a', 'negative-b']);
});

test('description-changed cases and selected evals are passed through for /check to run', () => {
  const r = run(project({ affected: { evals: { total: 5, selected: ['trigger-a', 'negative-b'], descriptionChanged: ['skills/s/SKILL.md'] } } }));
  assert.deepStrictEqual(r.json.evals.selected, ['trigger-a', 'negative-b']);
  assert.deepStrictEqual(r.json.evals.descriptionChanged, ['skills/s/SKILL.md']);
});

test('--no-run plans without executing the tests', () => {
  const r = run(project({ affectedExit: 1 }), '--no-run');
  assert.strictEqual(r.json.tests.status, 'NOT RUN');
  assert.strictEqual(r.code, 0);
});

test('validate is NOT RUN, not PASS, when the claude CLI is not on PATH', () => {
  const dir = project();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-bin-')); made.push(bin);
  fs.symlinkSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(), path.join(bin, 'git'));
  const r = spawnSync(process.execPath, [CLI, '--root', dir], { encoding: 'utf8', cwd: dir, env: { ...process.env, PATH: bin } });
  const json = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.strictEqual(json.validate.status, 'NOT RUN');
});

test('a fake claude that fails validate fails the check', () => {
  const dir = project();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-bin-')); made.push(bin);
  write(bin, 'claude', '#!/bin/sh\necho "bad frontmatter" >&2\nexit 1\n');
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  const r = spawnSync(process.execPath, [CLI, '--root', dir], { encoding: 'utf8', cwd: dir, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
  const json = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.strictEqual(json.validate.status, 'FAIL');
  assert.strictEqual(r.status, 1);
});

test('usage errors exit 2 with an error line', () => {
  const r = spawnSync(process.execPath, [CLI, '--bogus'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2);
  assert.ok(JSON.parse(r.stdout.trim()).error);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
