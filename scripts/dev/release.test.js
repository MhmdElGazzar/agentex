'use strict';
// Tests for scripts/dev/release.js — the mechanical steps of /release over throwaway git
// repos (a plugin repo with a bare origin, and a sibling marketplace repo).
// Run: node scripts/dev/release.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, 'release.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const made = [];
process.on('exit', () => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; };
function initRepo(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
}

// base/plugin (the plugin repo, origin = base/origin.git) and base/elgazzar-plugins (marketplace).
function project() {
  const base = tmp('agentex-release-');
  const dir = path.join(base, 'plugin'); fs.mkdirSync(dir);
  const origin = path.join(base, 'origin.git');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  initRepo(dir);
  write(dir, '.claude-plugin/plugin.json', '{\n  "$schema": "x",\n  "name": "agentex",\n  "displayName": "AgenTeX",\n  "version": "0.28.1",\n  "license": "MIT"\n}\n');
  write(dir, 'README.md', '# T\n\n[![Version](https://img.shields.io/badge/version-0.28.1-blue.svg)](./CHANGELOG.md)\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\nAll notable changes are documented here.\n\n## [0.28.1] — 2026-10-26\n### Fixed\n- Old.\n');
  write(dir, 'changelog.d/feat.md', '### Added\n- **A new thing.** It does a thing.\n');
  write(dir, 'scripts/wizard/schema.json', '{\n  "version": "1.0"\n}\n');
  fs.copyFileSync(path.join(__dirname, 'changelog.js'), path.join(dir, 'changelog.js'));
  fs.mkdirSync(path.join(dir, 'scripts/dev'), { recursive: true });
  fs.renameSync(path.join(dir, 'changelog.js'), path.join(dir, 'scripts/dev/changelog.js'));
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  git(dir, 'remote', 'add', 'origin', origin); git(dir, 'push', '-q', 'origin', 'main');
  const market = path.join(base, 'elgazzar-plugins'); fs.mkdirSync(market);
  const morigin = path.join(base, 'market-origin.git');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', morigin]);
  initRepo(market);
  write(market, '.claude-plugin/marketplace.json', '{\n  "name": "m",\n  "version": "9.9.9",\n  "plugins": [\n    {\n      "name": "agentex",\n      "version": "0.28.1"\n    }\n  ]\n}\n');
  git(market, 'add', '-A'); git(market, 'commit', '-qm', 'base');
  git(market, 'remote', 'add', 'origin', morigin); git(market, 'push', '-q', 'origin', 'main');
  return { base, dir, market };
}
function run(dir, ...args) {
  const r = spawnSync(process.execPath, [CLI, args[0], '--root', dir, ...args.slice(1)], { encoding: 'utf8', cwd: dir });
  const line = r.stdout.trim().split('\n').pop();
  return { code: r.status, json: line ? JSON.parse(line) : null, err: r.stderr };
}
const subject = (dir) => git(dir, 'log', '-1', '--pretty=%s').stdout.trim();
const clean = (dir) => git(dir, 'status', '--porcelain').stdout.trim() === '';

test('bump without --apply changes nothing and prints the plan', () => {
  const { dir } = project();
  const r = run(dir, 'bump', '0.29.0', '--date', '2026-11-02', '--headline', 'H');
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.json.applied, false);
  assert.strictEqual(r.json.from, '0.28.1');
  assert.strictEqual(r.json.to, '0.29.0');
  assert.ok(clean(dir), 'the working tree must be untouched');
});

test('bump --apply moves the three files, assembles the fragments and makes one commit', () => {
  const { dir } = project();
  const r = run(dir, 'bump', '0.29.0', '--date', '2026-11-02', '--headline', 'the headline', '--trailer', 'Co-Authored-By: T <t@t>', '--apply');
  assert.strictEqual(r.code, 0, r.err);
  assert.match(read(dir, '.claude-plugin/plugin.json'), /"version": "0\.29\.0"/);
  assert.match(read(dir, 'README.md'), /badge\/version-0\.29\.0-blue\.svg/);
  assert.match(read(dir, 'CHANGELOG.md'), /^## \[0\.29\.0\] — 2026-11-02$/m);
  assert.ok(!fs.existsSync(path.join(dir, 'changelog.d/feat.md')), 'the fragment is folded in and deleted');
  assert.strictEqual(subject(dir), 'chore: bump to 0.29.0 (the headline)');
  assert.match(git(dir, 'log', '-1', '--pretty=%B').stdout, /Co-Authored-By: T <t@t>/);
  assert.ok(clean(dir));
});

test('bump never touches the wizard schema version', () => {
  const { dir } = project();
  run(dir, 'bump', '0.29.0', '--date', '2026-11-02', '--headline', 'H', '--apply');
  assert.strictEqual(read(dir, 'scripts/wizard/schema.json'), '{\n  "version": "1.0"\n}\n');
});

test('bump refuses a dirty tree, a branch other than main, and a version that is not newer', () => {
  const { dir } = project();
  write(dir, 'stray.txt', 'x');
  assert.strictEqual(run(dir, 'bump', '0.29.0', '--headline', 'H', '--apply').code, 1);
  fs.rmSync(path.join(dir, 'stray.txt'));
  assert.strictEqual(run(dir, 'bump', '0.28.1', '--headline', 'H', '--apply').code, 1);
  assert.strictEqual(run(dir, 'bump', '0.2', '--headline', 'H').code, 2);
  git(dir, 'checkout', '-qb', 'feature/x');
  const r = run(dir, 'bump', '0.29.0', '--headline', 'H', '--apply');
  assert.strictEqual(r.code, 1);
  assert.match(r.json.error, /main/);
});

test('bump names a README badge that has drifted from plugin.json', () => {
  const { dir } = project();
  write(dir, 'README.md', '[![Version](https://img.shields.io/badge/version-0.28.0-blue.svg)](./CHANGELOG.md)\n');
  git(dir, 'commit', '-qam', 'drift');
  const r = run(dir, 'bump', '0.29.0', '--headline', 'H', '--apply');
  assert.strictEqual(r.code, 1);
  assert.match(r.json.error, /README badge says 0\.28\.0/);
});

test('marketplace edits only plugins[0].version in the sibling repo and commits there', () => {
  const { dir, market } = project();
  const r = run(dir, 'marketplace', '0.29.0', '--reason', 'R', '--apply');
  assert.strictEqual(r.code, 0, r.err);
  const text = read(market, '.claude-plugin/marketplace.json');
  assert.match(text, /"version": "0\.29\.0"/);
  assert.match(text, /"version": "9\.9\.9"/);
  assert.strictEqual(subject(market), 'chore: bump agentex to 0.29.0 (R)');
});

test('marketplace without --apply changes nothing, and refuses an unchanged version', () => {
  const { dir, market } = project();
  assert.strictEqual(run(dir, 'marketplace', '0.29.0', '--reason', 'R').json.applied, false);
  assert.ok(clean(market));
  assert.strictEqual(run(dir, 'marketplace', '0.28.1', '--reason', 'R', '--apply').code, 1);
});

test('clean removes a merged branch and worktree, records the sha, and keeps an unmerged branch', () => {
  const { dir, base } = project();
  git(dir, 'branch', 'feature/done');
  const sha = git(dir, 'rev-parse', 'feature/done').stdout.trim();
  const wt = path.join(base, 'wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'feature/wt', wt, 'main');
  git(dir, 'checkout', '-q', '-b', 'feature/open'); write(dir, 'o.txt', '1'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'open');
  git(dir, 'checkout', '-q', 'main');
  const r = run(dir, 'clean', '--branches', 'feature/done,feature/wt,feature/open', '--worktrees', wt, '--apply');
  assert.strictEqual(r.code, 1, 'the unmerged branch makes the run report a failure');
  const by = Object.fromEntries(r.json.items.map((i) => [i.name, i]));
  assert.strictEqual(by['feature/done'].status, 'DELETED');
  assert.strictEqual(by['feature/done'].sha, sha);
  assert.strictEqual(by['feature/open'].status, 'FAILED');
  assert.ok(git(dir, 'branch', '--list', 'feature/open').stdout.includes('feature/open'));
  assert.ok(!fs.existsSync(wt));
});

test('clean never deletes main or the current branch', () => {
  const { dir } = project();
  const r = run(dir, 'clean', '--branches', 'main', '--apply');
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.json.items[0].status, 'REFUSED');
  assert.ok(git(dir, 'branch', '--list', 'main').stdout.includes('main'));
});

test('clean without --apply deletes nothing', () => {
  const { dir } = project();
  git(dir, 'branch', 'feature/done');
  const r = run(dir, 'clean', '--branches', 'feature/done');
  assert.strictEqual(r.json.items[0].status, 'WOULD DELETE');
  assert.ok(git(dir, 'branch', '--list', 'feature/done').stdout.includes('feature/done'));
});

test('preflight passes on a clean main with reachable remotes', () => {
  const { dir } = project();
  const r = run(dir, 'preflight', '--skip-tests', '--skip-validate');
  assert.strictEqual(r.code, 0, JSON.stringify(r.json));
  assert.strictEqual(r.json.ok, true);
});

test('preflight fails on a dirty tree, on another branch, and when the marketplace repo is missing', () => {
  const { dir, market } = project();
  write(dir, 'stray.txt', 'x');
  assert.strictEqual(run(dir, 'preflight', '--skip-tests', '--skip-validate').code, 1);
  fs.rmSync(path.join(dir, 'stray.txt'));
  git(dir, 'checkout', '-qb', 'feature/x');
  assert.strictEqual(run(dir, 'preflight', '--skip-tests', '--skip-validate').code, 1);
  git(dir, 'checkout', '-q', 'main');
  fs.rmSync(market, { recursive: true, force: true });
  const r = run(dir, 'preflight', '--skip-tests', '--skip-validate');
  assert.strictEqual(r.code, 1);
  assert.ok(r.json.checks.some((c) => c.name === 'marketplace push' && c.status === 'FAIL'));
});

test('usage errors exit 2 with an error line', () => {
  const r = spawnSync(process.execPath, [CLI, 'nonsense'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2);
  assert.ok(JSON.parse(r.stdout.trim()).error);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
