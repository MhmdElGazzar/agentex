'use strict';
// Unit tests for the host-neutral manifest reader (scripts/lib/plugin_manifest.js).
// Run: node scripts/lib/plugin_manifest.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { manifestPath, readPluginManifest } = require('./plugin_manifest.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}
function root(manifests) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-manifest-'));
  for (const [sub, version] of Object.entries(manifests)) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, 'plugin.json'), JSON.stringify({ name: 'agentex', version }));
  }
  return dir;
}

test('main layout: reads .claude-plugin/plugin.json', () => {
  const dir = root({ '.claude-plugin': '1.0.0' });
  assert.strictEqual(manifestPath(dir), path.join(dir, '.claude-plugin', 'plugin.json'));
  assert.strictEqual(readPluginManifest(dir).version, '1.0.0');
});

test('Codex layout: no .claude-plugin, reads .codex-plugin/plugin.json', () => {
  const dir = root({ '.codex-plugin': '0.27.0' });
  assert.strictEqual(manifestPath(dir), path.join(dir, '.codex-plugin', 'plugin.json'));
  assert.strictEqual(readPluginManifest(dir).version, '0.27.0');
});

test('both present: the Claude manifest wins', () => {
  assert.strictEqual(readPluginManifest(root({ '.claude-plugin': '2.0.0', '.codex-plugin': '1.0.0' })).version, '2.0.0');
});

test('none present: the path names the Claude manifest and the read throws', () => {
  const dir = root({});
  assert.strictEqual(manifestPath(dir), path.join(dir, '.claude-plugin', 'plugin.json'));
  assert.throws(() => readPluginManifest(dir), /ENOENT/);
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
