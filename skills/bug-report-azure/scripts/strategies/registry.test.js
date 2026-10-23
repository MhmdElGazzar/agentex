'use strict';
// Tests for the bug-filing strategy registry (strategies/index.js) and the spine's use of it.
// Run: node skills/bug-report-azure/scripts/strategies/registry.test.js
// Offline. Covers: the fail-closed lookup (unregistered provider, missing member, provider/key
// mismatch: each exit 2 with ZERO requests), and the structural doctrine on bug-report.js
// (no adapter.name comparison, no provider literal).
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../bug-report.js');
const { REQUIRED_MEMBERS, makeRegistry, defaultRegistry } = require('./index.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.stack || e.message}`); }
}
for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}

const JIRA_CONFIG = { jira: { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com' } };
const ADO_CONFIG = { azure: { org: 'exampleorg', project: 'Sample Project', assignee: 'qa.engineer@example.com', bugCacheDays: 0 } };

function project(config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-br-reg-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, '.env'), 'AZURE_PAT=SENTINEL-PAT-registry-00112233\nJIRA_EMAIL=qa.engineer@example.com\nJIRA_API_TOKEN=SENTINEL-JIRA-registry-00112233\n');
  return dir;
}
function countingFetch() {
  const fn = async (url, opts = {}) => { fn.calls.push({ url: String(url), method: opts.method || 'GET' }); return { ok: true, status: 200, text: async () => '{}' }; };
  fn.calls = [];
  return fn;
}
// A complete strategy shell: every required member present, none of them ever called here.
function stub(provider, { omit = [], key } = {}) {
  const s = { provider, kinds: { plan: 'x.plan', review: 'x.review', planName: 'x plan' }, testCase: { screen() {}, blockedOptions() {}, prepare() {}, preflight() {}, execute() {} }, parentLabel: 'story key' };
  for (const m of REQUIRED_MEMBERS) if (!(m in s)) s[m] = () => {};
  for (const m of omit) delete s[m];
  return key ? { [key]: s } : { [provider]: s };
}
const ARGVS = [
  ['context', '--parent', 'PROJ-9', '--emit-intent'],
  ['prepare', '--intent', 'missing.json', '--plan', 'p.json'],
  ['execute', '--plan', 'missing.json'],
];

(async () => {
  await test('defaultRegistry registers ado, a complete strategy under its own key', async () => {
    assert.deepStrictEqual(defaultRegistry.providers().includes('ado'), true);
    for (const p of defaultRegistry.providers()) {
      const s = defaultRegistry.get(p);
      assert.strictEqual(s.provider, p);
      for (const m of REQUIRED_MEMBERS.filter((x) => x !== 'provider' && x !== 'kinds' && x !== 'testCase' && x !== 'parentLabel')) assert.strictEqual(typeof s[m], 'function', `${p}.${m}`);
      assert.strictEqual(typeof s.kinds.plan, 'string');
      assert.strictEqual(typeof s.kinds.review, 'string');
      for (const m of ['screen', 'blockedOptions', 'prepare', 'preflight', 'execute']) assert.strictEqual(typeof s.testCase[m], 'function', `${p}.testCase.${m}`);
    }
  });

  await test('a provider with an adapter but no strategy exits 2 naming it, with zero requests, on every command', async () => {
    const dir = project(JIRA_CONFIG);
    for (const argv of ARGVS) {
      const fetch = countingFetch();
      const r = await run(argv, { cwd: dir, fetch, registry: makeRegistry({ ado: defaultRegistry.get('ado') }) });
      assert.strictEqual(r.code, 2, JSON.stringify(r.out));
      assert.match(r.out.error.message, /'jira'/);
      assert.match(r.out.error.message, /bug-filing strategy/);
      assert.strictEqual(r.out.nothingWritten, true);
      assert.strictEqual(fetch.calls.length, 0);
    }
  });

  await test('a strategy missing a required member exits 2 naming the member, with zero requests', async () => {
    const dir = project(ADO_CONFIG);
    for (const member of ['readParent', 'normalizeIntent', 'approvalBug']) {
      const fetch = countingFetch();
      const r = await run(['context', '--parent', '9'], { cwd: dir, fetch, registry: makeRegistry(stub('ado', { omit: [member] })) });
      assert.strictEqual(r.code, 2, JSON.stringify(r.out));
      assert.match(r.out.error.message, new RegExp(member));
      assert.strictEqual(fetch.calls.length, 0);
    }
  });

  await test('a kinds or testCase member of the wrong shape exits 2, with zero requests', async () => {
    const dir = project(ADO_CONFIG);
    const badKinds = stub('ado'); badKinds.ado.kinds = { plan: 'x' };
    const badTestCase = stub('ado'); badTestCase.ado.testCase = { prepare() {} };
    for (const map of [badKinds, badTestCase]) {
      const fetch = countingFetch();
      const r = await run(['context'], { cwd: dir, fetch, registry: makeRegistry(map) });
      assert.strictEqual(r.code, 2, JSON.stringify(r.out));
      assert.strictEqual(fetch.calls.length, 0);
    }
  });

  await test('a strategy registered under another provider\'s key exits 2, with zero requests', async () => {
    const dir = project(ADO_CONFIG);
    const fetch = countingFetch();
    const r = await run(['context'], { cwd: dir, fetch, registry: makeRegistry(stub('jira', { key: 'ado' })) });
    assert.strictEqual(r.code, 2, JSON.stringify(r.out));
    assert.match(r.out.error.message, /declares provider 'jira'/);
    assert.strictEqual(fetch.calls.length, 0);
  });

  await test('an unknown command still prints usage without resolving a strategy', async () => {
    const dir = project(JIRA_CONFIG);
    const fetch = countingFetch();
    const r = await run(['bogus'], { cwd: dir, fetch, registry: makeRegistry({}) });
    assert.strictEqual(r.code, 2);
    assert.match(r.out.error.message, /usage: bug-report\.js/);
    assert.strictEqual(fetch.calls.length, 0);
  });

  await test('bug-report.js holds no adapter.name comparison and no provider literal', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'bug-report.js'), 'utf8')
      .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert.ok(!/adapter\.name\s*[!=]==?/.test(src), 'an adapter.name comparison');
    assert.ok(!/\badapter\.name\b/.test(src.replace(/`\$\{adapter\.name\}\\0/g, '').replace(/registry\.get\((?:opts\.)?adapter\.name\)/g, '')), 'a read of adapter.name other than the registry lookup and the tracker key');
    for (const literal of [/['"]ado['"]/, /['"]jira['"]/, /_apis/, /\bSystem\.[A-Z]/, /Microsoft\.VSTS/, /User Story/, /Azure/, /WIQL/i, /\bJira\b/]) {
      assert.ok(!literal.test(src), `provider literal ${literal} in bug-report.js`);
    }
  });

  await test('strategies hold no process spawning, force-exit or npm dependency', async () => {
    for (const name of fs.readdirSync(__dirname).filter((n) => n.endsWith('.js') && !n.endsWith('.test.js'))) {
      const src = fs.readFileSync(path.join(__dirname, name), 'utf8');
      assert.ok(!/child_process|process\.exit\(/.test(src), `${name} spawns or force-exits`);
      for (const m of src.matchAll(/require\('([^'.][^']*)'\)/g)) assert.ok(m[1].startsWith('node:'), `${name} requires a package: ${m[1]}`);
    }
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
