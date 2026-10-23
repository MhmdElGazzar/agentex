'use strict';
// Unit tests for scripts/lib/feedback_sanitize.js — the redaction a capture runs before it
// writes a learning (field-feedback-loop; spec appendix A4, layer 1).
// Run: node scripts/lib/feedback_sanitize.test.js
// Offline. Values that look like credentials are built at runtime from parts.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('./feedback_sanitize.js');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-fsan-'));
function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
}
const parts = (...p) => p.join('');
const ENV_SECRET = parts('SENTINEL_', 'SECRET_', 'VALUE_77');
const ctxFor = (dir, env = {}) => S.loadSecretContext(dir, { pluginRoot: PLUGIN_ROOT, env });
const redact = (t, ctx, opts) => S.redactSecrets(t, ctx, opts);

// A project with one long .env value and a short password named by an envSecret reference.
function secretProject() {
  const dir = tmp();
  write(dir, '.env', `API_TOKEN=${ENV_SECRET}\nADMIN_PASSWORD=Zq7!x\n`);
  write(dir, 'config/project.json', { login: { password: { envSecret: 'ADMIN_PASSWORD' } } });
  return dir;
}

test('the secret-scan core exports every function the redaction builds on (import pin)', () => {
  const core = require('./secret_scan_core.js');
  for (const name of ['buildNeedles', 'collectEnvSecretNames', 'canonicalSecretNames', 'labelBeforeValue', 'rightBoundaryOk', 'scanShapes']) {
    assert.strictEqual(typeof core[name], 'function', `${name} is exported`);
  }
  assert.ok(Array.isArray(core.SHAPE_PATTERNS) && core.SHAPE_PATTERNS.every((p) => p.re instanceof RegExp));
});

test('a long .env value is replaced wherever it occurs by the variable name; the name itself stays', () => {
  const ctx = ctxFor(secretProject());
  const r = redact(`set API_TOKEN to ${ENV_SECRET} and again ${ENV_SECRET}`, ctx);
  assert.strictEqual(r.text, 'set API_TOKEN to {env:API_TOKEN} and again {env:API_TOKEN}');
  assert.strictEqual(r.count, 2);
  assert.strictEqual(ctx.valueCheck, 'ran');
});

test('named: false uses <secret> for everything', () => {
  const ctx = ctxFor(secretProject());
  assert.strictEqual(redact(`value ${ENV_SECRET}`, ctx, { named: false }).text, 'value <secret>');
});

test('a short value with a password label is replaced; the same value without a label is not', () => {
  const ctx = ctxFor(secretProject());
  assert.strictEqual(redact('password: Zq7!x typed', ctx).text, 'password: {env:ADMIN_PASSWORD} typed');
  assert.strictEqual(redact('the word Zq7!x alone', ctx).text, 'the word Zq7!x alone');
});

test('a credential shape is replaced by <secret> even with no .env', () => {
  const ctx = ctxFor(tmp());
  const shape = parts('ghp', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8');
  assert.strictEqual(redact(`token ${shape} here`, ctx).text, 'token <secret> here');
  assert.strictEqual(ctx.valueCheck, 'skipped');
});

test('a value that exists only in the process environment, named by an envSecret reference, is replaced', () => {
  const dir = tmp();
  write(dir, 'config/project.json', { login: { password: { envSecret: 'PROC_ONLY_SECRET' } } });
  const ctx = ctxFor(dir, { PROC_ONLY_SECRET: parts('proc', 'only', 'value', '12345') });
  assert.strictEqual(redact(`typed ${parts('proc', 'only', 'value', '12345')}`, ctx).text, 'typed {env:PROC_ONLY_SECRET}');
});

test('an unparseable config file is recorded and skipped; the rest still redacts', () => {
  const dir = secretProject();
  write(dir, 'environments/qc.json', '{ nope');
  const ctx = ctxFor(dir);
  assert.deepStrictEqual(ctx.parseErrors.map((e) => e.rel), ['environments/qc.json']);
  assert.strictEqual(redact(`x ${ENV_SECRET}`, ctx).text, 'x {env:API_TOKEN}');
});

test('structural: no network module in feedback_sanitize.js and no process.exit', () => {
  const src = fs.readFileSync(path.join(__dirname, 'feedback_sanitize.js'), 'utf8');
  assert.ok(!/require\(['"](?:node:)?(?:net|http|https|dns|tls|dgram|child_process)['"]\)/.test(src));
  assert.ok(!src.includes('process.exit('));
});

console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
process.exitCode = failures.length ? 1 : 0;
