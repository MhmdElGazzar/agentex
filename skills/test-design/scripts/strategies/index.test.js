'use strict';
// Tests for the test-design strategy registry (strategies/index.js) and the
// create-cases.js spine's use of it.
// Run: node skills/test-design/scripts/strategies/index.test.js
// Offline. Covers: registry construction and its fail-closed lookup; the spine
// has no provider-name branch; an injected registry with no strategy (or an
// incomplete one) makes `story` and `--spec` exit 2 naming the problem with
// ZERO requests sent; the spine asserts validate()'s keys; the structural
// doctrine on every strategies/*.js module.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { REQUIRED_MEMBERS, createRegistry, defaultRegistry } = require('./index.js');
const cc = require('../create-cases.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}

const stub = (provider, omit = []) => {
  const s = { provider };
  for (const m of REQUIRED_MEMBERS) if (m !== 'provider') s[m] = async () => {};
  for (const m of omit) delete s[m];
  return s;
};
const refusal = (fn) => { try { fn(); } catch (e) { return e; } throw new Error('expected a refusal'); };

function proj(provider) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-ccidx-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  const cfg = provider === 'jira'
    ? { jira: { site: 'example', project: 'PROJ', assignee: 'qa@example.com' } }
    : { azure: { org: 'exampleorg', project: 'Sample Project', assignee: 'qa@example.com' } };
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify(cfg));
  fs.writeFileSync(path.join(dir, '.env'), provider === 'jira' ? 'JIRA_EMAIL=qa@example.com\nJIRA_API_TOKEN=SENTINEL-idx\n' : 'AZURE_PAT=SENTINEL-idx\n');
  const spec = path.join(dir, 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({ storyId: provider === 'jira' ? 'PROJ-1' : 101, artifactType: 'Task', cases: [{ title: 't', steps: [{ type: 'action', text: 'x' }] }] }));
  return { dir, spec };
}
function counting() {
  const calls = [];
  const fn = async (url, opts = {}) => { calls.push({ url: String(url), method: opts.method || 'GET' }); return { ok: true, status: 200, text: async () => '{}' }; };
  fn.calls = calls;
  return fn;
}

(async () => {
  await test('REQUIRED_MEMBERS is the interface: provider + readStory, validate, plan, intents, listCases', async () => {
    assert.deepStrictEqual(REQUIRED_MEMBERS, ['provider', 'readStory', 'validate', 'plan', 'intents', 'listCases']);
  });

  await test('defaultRegistry registers ado and jira, each a complete strategy under its own key', async () => {
    assert.deepStrictEqual(defaultRegistry.providers(), ['ado', 'jira']);
    for (const p of defaultRegistry.providers()) {
      const s = defaultRegistry.get(p);
      assert.strictEqual(s.provider, p);
      for (const m of REQUIRED_MEMBERS.slice(1)) assert.strictEqual(typeof s[m], 'function', `${p}.${m}`);
    }
  });

  await test('createRegistry: get() refuses unknown, incomplete and mis-keyed strategies with exit 2', async () => {
    const a = stub('acme');
    assert.strictEqual(createRegistry({ acme: a }).get('acme'), a);
    const e1 = refusal(() => createRegistry({ ado: stub('ado') }).get('jira'));
    assert.strictEqual(e1.exitCode, 2);
    assert.match(e1.message, /test-design strategy/);
    assert.match(e1.message, /'jira'/);
    const e2 = refusal(() => createRegistry({ acme: stub('acme', ['plan', 'intents']) }).get('acme'));
    assert.match(e2.message, /missing required member\(s\): plan, intents/);
    const e3 = refusal(() => createRegistry({ acme: stub('zeta') }).get('acme'));
    assert.match(e3.message, /registered under 'acme' declares provider 'zeta'/);
  });

  await test('the spine keeps its pinned exports', async () => {
    assert.strictEqual(typeof cc.run, 'function');
    assert.strictEqual(typeof cc.buildStepsXml, 'function');
    assert.strictEqual(cc.TESTED_BY_LINK, 'Microsoft.VSTS.Common.TestedBy-Reverse');
  });

  await test('AC2: create-cases.js has no adapter.name comparison, no provider literal dispatch and no runJiraSpec', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'create-cases.js'), 'utf8');
    const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.ok(!/adapter\.name\s*[=!]==?/.test(code), 'an adapter.name comparison');
    assert.ok(!/===?\s*'(jira|ado)'|'(jira|ado)'\s*===?/.test(code), 'a provider literal comparison');
    assert.ok(!/runJiraSpec/.test(code), 'runJiraSpec');
    assert.ok(/registry\.get\(adapter\.name\)/.test(code), 'the lookup goes through the registry');
  });

  for (const provider of ['ado', 'jira']) {
    await test(`AC3: [${provider}] a registry with no strategy for the provider -> story, --spec and cases exit 2 naming it, zero requests`, async () => {
      const other = provider === 'ado' ? 'jira' : 'ado';
      const registry = createRegistry({ [other]: stub(other) });
      const { dir, spec } = proj(provider);
      const f = counting();
      const s = await cc.run(['story', '--id', provider === 'jira' ? 'PROJ-1' : '101'], { cwd: dir, fetch: f, registry });
      assert.strictEqual(s.code, 2, JSON.stringify(s.out));
      assert.match(s.out.error.message, new RegExp(`'${provider}'`));
      const r = await cc.run(['--spec', spec], { cwd: dir, fetch: f, registry });
      assert.strictEqual(r.code, 2, JSON.stringify(r.out));
      assert.match(r.out.error.message, new RegExp(`'${provider}'`));
      const x = await cc.run(['--spec', spec, '--execute'], { cwd: dir, fetch: f, registry });
      assert.strictEqual(x.code, 2);
      const c = await cc.run(['cases', '--story', provider === 'jira' ? 'PROJ-1' : '101'], { cwd: dir, fetch: f, registry });
      assert.strictEqual(c.code, 2, JSON.stringify(c.out));
      assert.match(c.out.error.message, new RegExp(`'${provider}'`));
      assert.strictEqual(f.calls.length, 0, 'zero requests');
    });

    await test(`AC3: [${provider}] a strategy missing a member -> exit 2 naming the member, zero requests`, async () => {
      const registry = createRegistry({ [provider]: stub(provider, ['validate']) });
      const { dir, spec } = proj(provider);
      const f = counting();
      const s = await cc.run(['story', '--id', provider === 'jira' ? 'PROJ-1' : '101'], { cwd: dir, fetch: f, registry });
      const r = await cc.run(['--spec', spec], { cwd: dir, fetch: f, registry });
      const c = await cc.run(['cases', '--story', provider === 'jira' ? 'PROJ-1' : '101'], { cwd: dir, fetch: f, registry });
      for (const res of [s, r, c]) {
        assert.strictEqual(res.code, 2, JSON.stringify(res.out));
        assert.match(res.out.error.message, /missing required member\(s\): validate/);
      }
      assert.strictEqual(f.calls.length, 0, 'zero requests');
    });
  }

  await test('the spine asserts validate()\'s keys: an omitted key is named, not defaulted', async () => {
    const s = stub('ado'); s.validate = async () => ({ blocked: [], validation: {} });
    const { dir, spec } = proj('ado');
    const r = await cc.run(['--spec', spec], { cwd: dir, fetch: counting(), registry: createRegistry({ ado: s }) });
    assert.strictEqual(r.code, 1);
    assert.match(r.out.error.message, /omitted required key\(s\): cacheInfo, cacheStale, ctx/);
  });

  await test('structural doctrine: no process spawning, no force-exit, no npm dependencies in strategies/*.js', async () => {
    for (const n of fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && !f.endsWith('.fixture.js'))) {
      const code = fs.readFileSync(path.join(__dirname, n), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
      assert.ok(!/child_process|process\.exit\(/.test(code), `${n}: spawns or force-exits`);
      for (const m of code.matchAll(/require\('([^']+)'\)/g)) {
        assert.ok(m[1].startsWith('node:') || m[1].startsWith('.'), `${n}: non-builtin require ${m[1]}`);
      }
    }
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
