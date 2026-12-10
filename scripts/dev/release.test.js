'use strict';
// Tests for scripts/dev/release.js — version bump, changelog fold and marketplace sync over
// throwaway folders. Run: node scripts/dev/release.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { next } = require('./release.js');

const CLI = path.join(__dirname, 'release.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const made = [];
process.on('exit', () => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-release-')); made.push(d); return d; };

const PLUGIN = '{\n  "name": "agentex",\n  "version": "0.28.1",\n  "description": "x"\n}\n';
const README = '# AgenTeX\n\n[![Version](https://img.shields.io/badge/version-0.28.1-blue.svg)](./CHANGELOG.md)\n\nBody 0.28.1 stays.\n';
const CHANGELOG = '# Changelog\n\nIntro.\n\n## [0.28.1] — 2026-10-26\n### Fixed\n- Old.\n';
const FRAGMENT = '### Added\n\n- A new thing.\n';

function project({ plugin = PLUGIN, readme = README, fragments = { 'a.md': FRAGMENT } } = {}) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.claude-plugin'));
  fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), plugin);
  fs.writeFileSync(path.join(dir, 'README.md'), readme);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', '.gitkeep'), '');
  for (const [name, body] of Object.entries(fragments)) fs.writeFileSync(path.join(dir, 'changelog.d', name), body);
  return dir;
}
function run(...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const line = r.stdout.trim();
  return { code: r.status, err: r.stderr, json: line ? JSON.parse(line) : null };
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const snapshot = (dir) => ['README.md', 'CHANGELOG.md', '.claude-plugin/plugin.json'].map((f) => read(dir, f)).join('\0')
  + fs.readdirSync(path.join(dir, 'changelog.d')).sort().join(',');

test('next: patch, minor and major reset the lower parts', () => {
  assert.strictEqual(next('0.28.1', 'patch'), '0.28.2');
  assert.strictEqual(next('0.28.1', 'minor'), '0.29.0');
  assert.strictEqual(next('0.28.1', 'major'), '1.0.0');
});

test('bump minor: plugin.json, README badge and CHANGELOG change; fragments are removed; the rest is kept', () => {
  const dir = project();
  const r = run('--bump', 'minor', '--date', '2026-12-10', '--root', dir);
  assert.strictEqual(r.code, 0, r.err);
  assert.deepStrictEqual([r.json.from, r.json.to], ['0.28.1', '0.29.0']);
  assert.deepStrictEqual(r.json.fragments, ['changelog.d/a.md']);
  assert.strictEqual(read(dir, '.claude-plugin/plugin.json'), PLUGIN.replace('0.28.1', '0.29.0'));
  assert.ok(read(dir, 'README.md').includes('badge/version-0.29.0-blue'));
  assert.ok(read(dir, 'README.md').includes('Body 0.28.1 stays.'), 'only the badge changes');
  assert.match(read(dir, 'CHANGELOG.md'), /## \[0\.29\.0\] — 2026-12-10\n### Added\n- A new thing\.\n\n## \[0\.28\.1\]/);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'changelog.d')), ['.gitkeep']);
});

test('bump --dry-run: reports the plan and writes nothing', () => {
  const dir = project();
  const before = snapshot(dir);
  const r = run('--bump', 'patch', '--dry-run', '--root', dir);
  assert.strictEqual(r.code, 0, r.err);
  assert.strictEqual(r.json.to, '0.28.2');
  assert.match(r.json.section, /^## \[0\.28\.2\]/);
  assert.strictEqual(snapshot(dir), before);
});

test('bump with no fragments: exit 2, nothing written', () => {
  const dir = project({ fragments: {} });
  const before = snapshot(dir);
  const r = run('--bump', 'patch', '--root', dir);
  assert.strictEqual(r.code, 2);
  assert.match(r.json.error, /nothing to assemble/);
  assert.strictEqual(snapshot(dir), before);
});

test('bump with an invalid fragment: exit 1, the file named, nothing written', () => {
  const dir = project({ fragments: { 'bad.md': '### Removed\n- x\n' } });
  const before = snapshot(dir);
  const r = run('--bump', 'patch', '--root', dir);
  assert.strictEqual(r.code, 1);
  assert.match(r.json.error, /changelog\.d\/bad\.md/);
  assert.strictEqual(snapshot(dir), before);
});

test('bump with no README badge, or a badge on another version: exit 2, nothing written', () => {
  for (const readme of ['# AgenTeX\n', README.replace('version-0.28.1', 'version-0.27.0')]) {
    const dir = project({ readme });
    const before = snapshot(dir);
    const r = run('--bump', 'patch', '--root', dir);
    assert.strictEqual(r.code, 2);
    assert.match(r.json.error, /README\.md/);
    assert.strictEqual(snapshot(dir), before);
  }
});

test('usage: an unknown level, both modes, or neither → exit 2', () => {
  assert.strictEqual(run('--bump', 'huge').code, 2);
  assert.strictEqual(run('--bump', 'patch', '--marketplace', 'm.json', '--version', '1.0.0').code, 2);
  assert.strictEqual(run().code, 2);
  assert.strictEqual(run('--marketplace', 'm.json').code, 2);
});

const MARKET = `{
  "name": "elgazzar-plugins",
  "plugins": [
    { "name": "agenpm",
      "version": "0.2.1" },
    {
      "name": "agentex",
      "source": { "source": "github" },
      "version": "0.28.1",
      "license": "MIT"
    }
  ]
}
`;

test('marketplace: only agentex\'s version changes, other plugins and the layout are kept', () => {
  const file = path.join(tmp(), 'marketplace.json');
  fs.writeFileSync(file, MARKET);
  const r = run('--marketplace', file, '--version', '0.29.0');
  assert.strictEqual(r.code, 0, r.err);
  assert.deepStrictEqual([r.json.from, r.json.to, r.json.changed], ['0.28.1', '0.29.0', true]);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), MARKET.replace('"version": "0.28.1"', '"version": "0.29.0"'));
});

test('marketplace: already on the version → changed false, file untouched; unknown plugin → exit 2', () => {
  const file = path.join(tmp(), 'marketplace.json');
  fs.writeFileSync(file, MARKET);
  const same = run('--marketplace', file, '--version', '0.28.1');
  assert.strictEqual(same.code, 0);
  assert.strictEqual(same.json.changed, false);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), MARKET);
  const missing = run('--marketplace', file, '--version', '1.0.0', '--plugin', 'nope');
  assert.strictEqual(missing.code, 2);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), MARKET);
});

test('marketplace --dry-run writes nothing', () => {
  const file = path.join(tmp(), 'marketplace.json');
  fs.writeFileSync(file, MARKET);
  const r = run('--marketplace', file, '--version', '0.29.0', '--dry-run');
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.json.changed, true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), MARKET);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
