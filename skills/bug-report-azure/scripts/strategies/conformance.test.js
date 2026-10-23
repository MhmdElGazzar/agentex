'use strict';
// Shared conformance suite: the properties EVERY registered bug-filing strategy must have (the
// golden suite pins the ADO bytes; this pins the contract). Run:
//   node skills/bug-report-azure/scripts/strategies/conformance.test.js
//
// It iterates defaultRegistry.providers() — no hand-maintained list — and requires
// conformance/<provider>.fixture.js for each; a registered strategy without a fixture FAILS. It
// then registers a synthetic third provider ('acme': an in-memory adapter and a stub strategy)
// and runs it through the UNMODIFIED bug-report.js spine and the same checks — a new tracker is
// an adapter, a strategy and one registry line.
//
// Fixture contract (conformance/<provider>.fixture.js), or `inMemory` for acme:
//   parent          the story reference the intent hangs the Bug under
//   writeSteps      how many writes a one-attachment filing makes
//   project(dir)    writes config/project.json, a .env with sentinel credentials, evidence.png
//   routes()        fake-fetch routes for the happy flow (inMemory fixtures: inMemory(failAt))
//   intent(dir)     a complete intent: one attachment, test-case action skip
//   isWrite(call)   true for a board write request
//   isUpload(call), uploadedDigest(call)   the evidence upload and the sha256 of the bytes it carries
//                   (uploadedDigest may be async)
// Offline: every request goes to an injected fake fetch (or the in-memory acme adapter).
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../bug-report.js');
const { REQUIRED_MEMBERS, makeRegistry, defaultRegistry } = require('./index.js');
const { normalizeEvidence, nonEmpty, RAW_INTENT_CONTRACT, buildScaffoldSection } = require('../intent-contract.js');
const { WritePlan } = require(path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker', 'ledger.js'));

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.stack || e.message}`); }
}
for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}
const NOW = () => '2026-09-08T12:00:00.000Z';

// Fake fetch: routes as in the other suites; the failAt-th WRITE (per fixture.isWrite) answers 500.
function fakeFetch(routes, isWrite, failAt) {
  const calls = []; let writes = 0;
  const fn = async (url, opts = {}) => {
    const call = { method: opts.method || 'GET', url: String(url), body: opts.body };
    calls.push(call);
    if (isWrite(call) && ++writes === failAt) return { ok: false, status: 500, text: async () => JSON.stringify({ message: 'write denied' }) };
    for (const r of routes) {
      if ((r.method || 'GET') !== call.method || !call.url.includes(r.match)) continue;
      const resp = r.respond ? r.respond(call) : r;
      const status = resp.status || 200;
      return { ok: status < 300, status, text: async () => (resp.text !== undefined ? resp.text : JSON.stringify(resp.json ?? {})) };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

// One complete filing in a fresh project: context -> prepare, then `execute` is the caller's.
async function setup(fixture, registry, { failAt } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-bug-conf-'));
  fixture.project(dir);
  let fetch; let calls; let seam = {};
  if (fixture.inMemory) {
    const mem = fixture.inMemory(dir, failAt);
    calls = mem.calls; seam = { resolveTracker: () => mem.adapter };
  } else {
    fetch = fakeFetch(fixture.routes(), fixture.isWrite, failAt); calls = fetch.calls;
  }
  const opts = { cwd: dir, fetch, registry, now: NOW, ...seam };
  const intentFile = path.join(dir, 'intent.json');
  fs.writeFileSync(intentFile, JSON.stringify(fixture.intent(dir)));
  const reviewed = await run(['context', '--intent', intentFile], opts);
  assert.strictEqual(reviewed.code, 0, JSON.stringify(reviewed.out));
  const plan = path.join(dir, 'plan.json');
  const prepared = await run(['prepare', '--intent', intentFile, '--duplicate-review', reviewed.out.duplicateReview.reviewId, '--plan', plan], opts);
  assert.strictEqual(prepared.code, 0, JSON.stringify(prepared.out));
  return { dir, opts, calls, plan, prepared, exec: () => run(['execute', '--plan', plan], opts) };
}

async function conformance(key, strategy, fixture, registry) {
  const writes = (calls) => calls.filter(fixture.isWrite);

  await test(`[${key}] every required member exists; provider === its registry key`, async () => {
    for (const m of REQUIRED_MEMBERS) assert.ok(m in strategy, `${key}.${m}`);
    assert.strictEqual(strategy.provider, key);
    assert.strictEqual(registry.get(key), strategy);
  });

  await test(`[${key}] context and prepare make no write request`, async () => {
    const s = await setup(fixture, registry);
    assert.strictEqual(writes(s.calls).length, 0);
    assert.strictEqual(s.prepared.out.approval.nothingWritten, true);
    assert.strictEqual(s.prepared.out.approval.writePlan.length, fixture.writeSteps);
  });

  await test(`[${key}] execute under AGENTEX_CI=1 makes zero requests and leaves the plan unused`, async () => {
    const s = await setup(fixture, registry);
    const before = s.calls.length;
    process.env.AGENTEX_CI = '1';
    let r;
    try { r = await s.exec(); } finally { delete process.env.AGENTEX_CI; }
    assert.strictEqual(r.code, 2);
    assert.strictEqual(r.out.blocked[0].reason, 'ci-mode');
    assert.strictEqual(s.calls.length, before);
    assert.strictEqual((await s.exec()).code, 0, 'the plan was not consumed by the CI refusal');
  });

  await test(`[${key}] a plan runs once`, async () => {
    const s = await setup(fixture, registry);
    const first = await s.exec();
    assert.strictEqual(first.code, 0, JSON.stringify(first.out));
    assert.strictEqual(first.out.ledger.length, fixture.writeSteps);
    const after = writes(s.calls).length;
    const second = await s.exec();
    assert.strictEqual(second.code, 2);
    assert.strictEqual(second.out.blocked[0].reason, 'plan-already-used');
    assert.strictEqual(writes(s.calls).length, after);
  });

  for (let k = 1; k <= fixture.writeSteps; k++) {
    await test(`[${key}] a failure at write ${k} of ${fixture.writeSteps} gives a complete ledger`, async () => {
      const s = await setup(fixture, registry, { failAt: k });
      const r = await s.exec();
      assert.strictEqual(r.code, 1, JSON.stringify(r.out));
      assert.strictEqual(r.out.ledger.length, fixture.writeSteps);
      r.out.ledger.forEach((entry, i) => {
        assert.strictEqual(entry.status, i + 1 < k ? 'done' : (i + 1 === k ? 'failed' : 'not-attempted'), `entry ${i + 1}: ${JSON.stringify(entry)}`);
      });
      assert.strictEqual(writes(s.calls).length, k, 'no write after the failing one, no retry');
    });
  }

  await test(`[${key}] the uploaded evidence is the bytes the plan checked`, async () => {
    const s = await setup(fixture, registry);
    const proof = JSON.parse(fs.readFileSync(s.plan, 'utf8')).attachmentProofs[0].sha256;
    assert.strictEqual((await s.exec()).code, 0);
    const uploads = s.calls.filter(fixture.isUpload);
    assert.strictEqual(uploads.length, 1);
    assert.strictEqual(await fixture.uploadedDigest(uploads[0]), proof);
  });

  await test(`[${key}] evidence changed after prepare blocks before any write`, async () => {
    const s = await setup(fixture, registry);
    fs.appendFileSync(path.join(s.dir, 'evidence.png'), Buffer.from([1]));
    const r = await s.exec();
    assert.strictEqual(r.code, 2);
    assert.strictEqual(r.out.blocked[0].reason, 'evidence-changed');
    assert.strictEqual(writes(s.calls).length, 0);
  });
}

// ════ the synthetic third provider: 'acme' ═════════════════════════════════════════════════
function acmeInMemory(dir, failAt) {
  const calls = []; let writes = 0;
  const write = (method, url, body) => {
    calls.push({ method, url, body });
    if (++writes === failAt) throw new Error('write denied');
    return { id: `ACME-${100 + writes}`, url: `https://tracker.example/acme/browse/ACME-${100 + writes}` };
  };
  const adapter = {
    name: 'acme', cwd: dir,
    config: { base: 'https://tracker.example/acme', project: 'ACME', assignees: [] },
    webUrl: (id) => `https://tracker.example/acme/browse/${id}`,
    write,
  };
  return { adapter, calls };
}
const sameKey = (a, b) => Boolean(a && b && String(a).toUpperCase() === String(b).toUpperCase());
const acme = {
  provider: 'acme',
  kinds: { plan: 'agentex.acme-bug-plan', review: 'agentex.acme-bug-duplicate-review', planName: 'acme bug plan' },
  parentLabel: 'story key',
  sanitize: (t) => String(t),
  failureMessage: (e) => (e && e.message) || 'failed',
  operationName: (o) => String(o || 'operation'),
  resultMessage: (o) => JSON.stringify((o && (o.error || o.blocked)) || 'failed'),
  agentUrl: (u) => (nonEmpty(u) ? String(u) : null),
  fieldName: (r) => String(r),
  parseParentRef: (v) => (/^ACME-\d+$/i.test(String(v)) ? String(v).toUpperCase() : null),
  sameRef: sameKey,
  readFields: async () => ({ cacheInfo: { rebuilt: false, cache: { builtAt: 'never' } }, fieldMap: {}, blocked: [] }),
  readTemplate: async () => ({ template: { configured: false }, templateFields: {}, blocked: [] }),
  readParent: async (adapter, ref) => ({ parent: { id: String(ref).toUpperCase(), type: 'Story', title: 'A story', state: 'Open' }, parentRaw: {}, blocked: [] }),
  beforeDiscovery: async () => {},
  parentCandidates: async () => [],
  projectCandidates: async () => [],
  duplicateCandidates: async () => [],
  publicContext: (runtime) => ({ template: runtime.template, parent: runtime.parent, defaults: {}, metadata: { refreshed: false } }),
  intentScaffold: () => buildScaffoldSection(RAW_INTENT_CONTRACT.scaffold),
  normalizeIntent(intent, runtime) {
    const blocked = [];
    const evidence = normalizeEvidence(intent, blocked, runtime.adapter.cwd);
    return {
      blocked, evidence, testCase: { action: 'skip' }, classificationReason: intent.classificationReason,
      flags: { allowDuplicate: false, noScreenshots: false, force: false },
      bugSpec: { title: intent.title, parentStoryId: String(intent.parentStoryId).toUpperCase(), attachments: evidence.attach },
    };
  },
  sanitizeBlock: (b) => b,
  async createBug(args, { spec, adapter }) {
    const base = [{ step: 'create-bug' }, ...spec.attachments.map((file) => ({ step: 'upload-attachment', file })), { step: 'link-story' }];
    if (!args.includes('--execute')) return { code: 0, out: { ok: true, mode: 'plan', validation: {}, plan: base } };
    let key = null;
    const intents = [
      { step: 'create-bug', describe: 'create', run: async () => { const r = adapter.write('POST', 'https://tracker.example/acme/items', spec.title); key = r.id; return r; } },
      ...spec.attachments.map((file) => ({ step: 'upload-attachment', describe: 'attach', run: async () => adapter.write('POST', `https://tracker.example/acme/items/attachments`, fs.readFileSync(file)) })),
      { step: 'link-story', describe: 'link', run: async () => adapter.write('POST', 'https://tracker.example/acme/links', `${key}->${spec.parentStoryId}`) },
    ];
    const ledger = await new WritePlan(intents).execute();
    const ok = ledger.every((l) => l.status === 'done');
    return { code: ok ? 0 : 1, out: { ok, mode: 'executed', ledger, created: { bugId: key } } };
  },
  semanticBugPlan: (plan) => plan.map((p) => ({ scope: 'bug', step: p.step, effect: p.step, ...(p.file ? { file: p.file } : {}) })),
  semanticBugLedger: (ledger) => ledger.map((l) => ({ scope: 'bug', step: l.step, effect: l.step, status: l.status, ...(l.reason ? { reason: l.reason } : {}) })),
  approvalBug: (normalized) => ({ title: normalized.bugSpec.title }),
  testCase: {
    screen: () => null,
    blockedOptions: async () => {},
    prepare: async ({ normalized }) => ({ summary: normalized.testCase, plan: [] }),
    preflight: async () => null,
    execute: async () => null,
  },
};
const acmeFixture = {
  parent: 'ACME-1',
  writeSteps: 3,
  project(dir) {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'project.json'), '{}');
    fs.writeFileSync(path.join(dir, 'evidence.png'), require('./conformance/ado.fixture.js').pngBytes());
  },
  inMemory: acmeInMemory,
  intent: (dir) => ({
    title: 'Payment fails', summary: 's', steps: ['a', 'b'], expected: 'e', actual: 'a', severity: 'High', priority: 'High',
    classificationReason: 'r', parentStoryId: 'ACME-1', evidence: { attach: [path.join(dir, 'evidence.png')], reject: [] },
  }),
  isWrite: (call) => call.method === 'POST',
  isUpload: (call) => call.url.endsWith('/attachments'),
  uploadedDigest: (call) => crypto.createHash('sha256').update(call.body).digest('hex'),
};

(async () => {
  const providers = defaultRegistry.providers();
  for (const p of providers) {
    let fixture = null;
    try { fixture = require(`./conformance/${p}.fixture.js`); } catch { /* reported below */ }
    await test(`[${p}] a registered strategy has a conformance fixture`, async () => assert.ok(fixture, `conformance/${p}.fixture.js is missing`));
    if (fixture) await conformance(p, defaultRegistry.get(p), fixture, defaultRegistry);
  }
  const withAcme = makeRegistry({ ...Object.fromEntries(providers.map((p) => [p, defaultRegistry.get(p)])), acme });
  await conformance('acme', acme, acmeFixture, withAcme);

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
