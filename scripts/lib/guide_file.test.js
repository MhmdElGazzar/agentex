'use strict';
// Tests for the CLAUDE.md guidance bullet (scripts/lib/guide_file.js).
// Run: node scripts/lib/guide_file.test.js
// The Antigravity version of this module is tested in scripts/hosts/build_host.test.js, from the built branch.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CLAUDE_MD_BULLET, claudeMdHasBullet, ensureClaudeMdBullet } = require('./guide_file.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-guide-'));
let n = 0;
function proj(files = {}) {
  const dir = path.join(root, `p${n++}`);
  fs.mkdirSync(dir);
  for (const [f, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), content);
  return dir;
}
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');

test('no CLAUDE.md: created with the bullet, and no other file appears', () => {
  const dir = proj();
  assert.strictEqual(claudeMdHasBullet(dir), false);
  assert.deepStrictEqual(ensureClaudeMdBullet(dir), { kind: 'created', path: 'CLAUDE.md', note: 'created with executions/ guidance' });
  assert.deepStrictEqual(fs.readdirSync(dir), ['CLAUDE.md']);
  assert.strictEqual(read(dir, 'CLAUDE.md'), CLAUDE_MD_BULLET);
  assert.strictEqual(claudeMdHasBullet(dir), true);
});

test('an existing CLAUDE.md is only appended to, with or without a last newline, and a second run changes nothing', () => {
  for (const own of ['# Mine', '# Mine\n']) {
    const dir = proj({ 'CLAUDE.md': own });
    assert.strictEqual(ensureClaudeMdBullet(dir).note, 'executions/ guidance appended');
    assert.strictEqual(read(dir, 'CLAUDE.md'), `# Mine\n\n${CLAUDE_MD_BULLET}`);
    assert.deepStrictEqual(ensureClaudeMdBullet(dir), { kind: 'skipped', path: 'CLAUDE.md', note: 'equivalent guidance already present' });
    assert.strictEqual(read(dir, 'CLAUDE.md'), `# Mine\n\n${CLAUDE_MD_BULLET}`);
  }
});

test('dryRun reports the same action and writes nothing', () => {
  const fresh = proj();
  assert.strictEqual(ensureClaudeMdBullet(fresh, { dryRun: true }).kind, 'created');
  assert.deepStrictEqual(fs.readdirSync(fresh), []);
  const own = proj({ 'CLAUDE.md': '# Mine\n' });
  assert.strictEqual(ensureClaudeMdBullet(own, { dryRun: true }).note, 'executions/ guidance appended');
  assert.strictEqual(read(own, 'CLAUDE.md'), '# Mine\n');
});

test('a CLAUDE.md that is a link to a file kept elsewhere gets the bullet in that file', () => {
  const shared = path.join(proj({ 'shared.md': '# Shared\n' }), 'shared.md');
  const dir = proj();
  try { fs.symlinkSync(shared, path.join(dir, 'CLAUDE.md')); }
  catch (e) { if (e.code !== 'EPERM') throw e; return; } // Windows without the right to make links
  assert.strictEqual(ensureClaudeMdBullet(dir).note, 'executions/ guidance appended');
  assert.strictEqual(fs.readFileSync(shared, 'utf8'), `# Shared\n\n${CLAUDE_MD_BULLET}`);
});

fs.rmSync(root, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
