'use strict';
// Shared conformance suite: the properties EVERY registered test-design
// strategy must have (the golden suite pins the bytes; this pins the contract).
// Run: node skills/test-design/scripts/strategies/conformance.test.js
//
// It iterates defaultRegistry.providers() — no hand-maintained list — and
// requires conformance/<provider>.fixture.js for each; a registered strategy
// without a fixture FAILS. Then it registers a synthetic third provider
// ('acme': an in-memory adapter + a stub strategy) and runs it through the
// UNMODIFIED create-cases.js spine and the same checks — a new tracker is an
// adapter, a strategy, and one registry line.
//
// Fixture contract (conformance/<provider>.fixture.js):
//   refs           { story, nonStory, missing }   story refs the routes answer for
//   sentinels      credential strings that must appear in zero output bytes
//   project(dir)   writes config/project.json and a .env with sentinel credentials
//   routes(s)      fake-fetch routes for s = 'happy' | 'non-story' (refs.nonStory
//                  is not a story) | 'story-missing' | { failWriteAt: k } (the
//                  k-th board write fails). A route may carry respond(call, n).
//   spec(refs)     a valid spec for refs.story with two cases
//   isWrite(call)  true for a board write request
//   casesCount     how many cases `cases --story refs.story` returns under 'happy'
//   nonStoryReason the blocked reason this provider emits for a non-story item
//   q11            OPTIONAL { reason, spec(refs) }: a spec lacking the choice only
//                  the user can make (Jira's artifact type) — it must block, with
//                  no plan and no write, in a dry run AND under --execute
//   inMemory(s)    OPTIONAL (synthetic providers): { adapter, calls } instead of
//                  routes; calls entries carry the same shape isWrite reads
// Offline: every request goes to an injected fake fetch (or the in-memory acme
// adapter). No network, ever.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../create-cases.js');
const { REQUIRED_MEMBERS, createRegistry, defaultRegistry } = require('./index.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

for (const k of Object.keys(process.env)) {
  if (k.startsWith('AZURE_') || k.startsWith('JIRA_') || k === 'AGENTEX_CI') delete process.env[k];
}

function fakeFetch(routes) {
  const calls = []; const hits = new Map();
  const fn = async (url, opts = {}) => {
    const call = { method: opts.method || 'GET', url: String(url), body: opts.body };
    calls.push(call);
    for (const r of routes) {
      if ((r.method || 'GET') !== call.method || !call.url.includes(r.match)) continue;
      const n = (hits.get(r) || 0) + 1; hits.set(r, n);
      const resp = r.respond ? r.respond(call, n) : r;
      const status = resp.status || 200;
      const text = resp.text !== undefined ? resp.text : JSON.stringify(resp.json ?? {});
      return { ok: status < 300, status, text: async () => text };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  fn.calls = calls;
  return fn;
}

// One run of the spine against a fixture scenario.
async function exec(fixture, registry, scenario, argv, spec) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-ccconf-'));
  fixture.project(dir);
  const specFile = path.join(dir, 'spec.json');
  if (spec) fs.writeFileSync(specFile, JSON.stringify(spec));
  const args = argv.map((a) => (a === '{SPEC}' ? specFile : a));
  if (fixture.inMemory) {
    const { adapter, calls } = fixture.inMemory(scenario);
    const r = await run(args, { cwd: dir, registry, resolveTracker: () => adapter });
    return { ...r, calls };
  }
  const f = fakeFetch(fixture.routes(scenario));
  const r = await run(args, { cwd: dir, fetch: f, registry });
  return { ...r, calls: f.calls };
}

const missingFixtures = (registry) => registry.providers().filter((p) =>
  !fs.existsSync(path.join(__dirname, 'conformance', `${p}.fixture.js`)));

async function conformance(key, strategy, fixture, registry) {
  const { refs } = fixture;
  const writes = (r) => r.calls.filter(fixture.isWrite);
  const SPEC = ['--spec', '{SPEC}'];

  await test(`[${key}] 1. every interface member exists with the right type; provider === its registry key`, async () => {
    for (const m of REQUIRED_MEMBERS) {
      assert.strictEqual(typeof strategy[m], m === 'provider' ? 'string' : 'function', `${key}.${m}`);
    }
    assert.strictEqual(strategy.provider, key);
    assert.strictEqual(registry.get(key), strategy);
  });

  await test(`[${key}] 2. story read: a story is exit 0 with id/title/url; a non-story is exit 1; both read-only`, async () => {
    const ok = await exec(fixture, registry, 'happy', ['story', '--id', String(refs.story)]);
    assert.strictEqual(ok.code, 0, JSON.stringify(ok.out));
    for (const k of ['id', 'type', 'title', 'url']) assert.ok(ok.out.story[k] !== undefined, `story.${k}`);
    const bad = await exec(fixture, registry, 'non-story', ['story', '--id', String(refs.nonStory)]);
    assert.strictEqual(bad.code, 1, JSON.stringify(bad.out));
    assert.strictEqual(bad.out.ok, false);
    assert.strictEqual(writes(ok).length + writes(bad).length, 0);
  });

  await test(`[${key}] 3. dry run: exit 0, a plan of {step,title,describe,request} per intent, spine key order, zero writes`, async () => {
    const r = await exec(fixture, registry, 'happy', SPEC, fixture.spec(refs));
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.deepStrictEqual(Object.keys(r.out), ['ok', 'mode', 'validation', 'plan', 'cache']);
    assert.strictEqual(r.out.mode, 'plan');
    assert.ok(Array.isArray(r.out.plan) && r.out.plan.length >= fixture.spec(refs).cases.length);
    for (const p of r.out.plan) {
      for (const k of ['step', 'title', 'describe', 'request']) assert.ok(p[k] !== undefined, `plan entry .${k}`);
    }
    assert.strictEqual(writes(r).length, 0, 'a dry run writes nothing');
  });

  await test(`[${key}] 4. a non-story and a missing story block (exit 2, the provider's reason, no plan, zero writes)`, async () => {
    const a = await exec(fixture, registry, 'non-story', SPEC, fixture.spec(refs));
    assert.strictEqual(a.code, 2, JSON.stringify(a.out));
    assert.ok(a.out.blocked.some((b) => b.reason === fixture.nonStoryReason), JSON.stringify(a.out.blocked));
    assert.ok(!('plan' in a.out));
    const b = await exec(fixture, registry, 'story-missing', SPEC, fixture.spec(refs));
    assert.strictEqual(b.code, 2, JSON.stringify(b.out));
    assert.ok(b.out.blocked.some((x) => x.reason === 'story-not-found'));
    assert.strictEqual(writes(a).length + writes(b).length, 0);
  });

  await test(`[${key}] 5. --execute: exit 0, an all-done ledger, created {storyId, testCases[{id,url,title}]} in spec order`, async () => {
    const spec = fixture.spec(refs);
    const r = await exec(fixture, registry, 'happy', [...SPEC, '--execute'], spec);
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.strictEqual(r.out.mode, 'executed');
    assert.ok(r.out.ledger.length >= spec.cases.length && r.out.ledger.every((l) => l.status === 'done'));
    assert.ok(r.out.created.storyId !== undefined && r.out.created.storyId !== null);
    assert.deepStrictEqual(r.out.created.testCases.map((c) => c.title), spec.cases.map((c) => c.title));
    for (const c of r.out.created.testCases) { assert.ok(c.id); assert.ok(c.url); }
    assert.ok(writes(r).length >= spec.cases.length);
  });

  await test(`[${key}] 6. a failing write: exit 1, a partial ledger, nothing after the failure attempted, created ids still surfaced`, async () => {
    const spec = fixture.spec(refs);
    const r = await exec(fixture, registry, { failWriteAt: 2 }, [...SPEC, '--execute'], spec);
    assert.strictEqual(r.code, 1, JSON.stringify(r.out));
    assert.strictEqual(r.out.ok, false);
    const statuses = r.out.ledger.map((l) => l.status);
    assert.strictEqual(statuses[0], 'done');
    assert.ok(statuses.includes('failed'));
    assert.ok(statuses.slice(statuses.indexOf('failed') + 1).every((s) => s === 'not-attempted'));
    assert.ok(Array.isArray(r.out.created.testCases));
    assert.ok(r.out.created.testCases.length >= 1, 'the id written before the failure is kept');
  });

  if (fixture.q11) {
    await test(`[${key}] 7. Q11: while the user's choice is missing, no plan and no write — dry run and --execute`, async () => {
      const spec = fixture.q11.spec(refs);
      const d = await exec(fixture, registry, 'happy', SPEC, spec);
      const x = await exec(fixture, registry, 'happy', [...SPEC, '--execute'], spec);
      for (const r of [d, x]) {
        assert.strictEqual(r.code, 2, JSON.stringify(r.out));
        assert.ok(r.out.blocked.some((b) => b.reason === fixture.q11.reason), JSON.stringify(r.out.blocked));
        assert.ok(!('plan' in r.out) && !('ledger' in r.out));
        assert.strictEqual(writes(r).length, 0, 'no write while the choice is missing');
      }
    });
  }

  await test(`[${key}] 9. cases --story: the spine's shape (ok, story, count, cases), each case's contract keys, steps parsed, zero writes; --out keeps counts on stdout`, async () => {
    const r = await exec(fixture, registry, 'happy', ['cases', '--story', String(refs.story)]);
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.deepStrictEqual(Object.keys(r.out).slice(0, 4), ['ok', 'story', 'count', 'cases']);
    for (const k of ['id', 'title', 'url']) assert.ok(r.out.story[k] !== undefined, `story.${k}`);
    assert.strictEqual(r.out.count, fixture.casesCount);
    assert.strictEqual(r.out.cases.length, fixture.casesCount);
    for (const c of r.out.cases) {
      for (const k of ['id', 'title', 'state', 'type', 'via', 'url', 'steps']) assert.ok(k in c, `case.${k}`);
      assert.ok(Array.isArray(c.steps) && c.steps.length >= 1 && c.steps.every((s) => s.type && s.text !== undefined));
    }
    assert.strictEqual(writes(r).length, 0);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-ccconf-'));
    fixture.project(dir);
    const o = fixture.inMemory ? fixture.inMemory('happy') : null;
    const f = o ? null : fakeFetch(fixture.routes('happy'));
    const res = await run(['cases', '--story', String(refs.story), '--out', 'out/cases.json'], o
      ? { cwd: dir, registry, resolveTracker: () => o.adapter } : { cwd: dir, fetch: f, registry });
    assert.deepStrictEqual(res.out, { ok: true, out: 'out/cases.json', count: fixture.casesCount });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'out', 'cases.json'), 'utf8')).cases.length, fixture.casesCount);
  });

  await test(`[${key}] 8. no credential in any output byte, across every mode`, async () => {
    const outs = [];
    outs.push((await exec(fixture, registry, 'happy', ['story', '--id', String(refs.story)])).out);
    outs.push((await exec(fixture, registry, 'happy', SPEC, fixture.spec(refs))).out);
    outs.push((await exec(fixture, registry, 'happy', [...SPEC, '--execute'], fixture.spec(refs))).out);
    outs.push((await exec(fixture, registry, { failWriteAt: 1 }, [...SPEC, '--execute'], fixture.spec(refs))).out);
    const all = JSON.stringify(outs);
    for (const s of fixture.sentinels || []) assert.ok(!all.includes(s), 'a credential leaked');
  });
}

// ── the synthetic third provider: an in-memory adapter + a stub strategy ──────
function acmeFixture() {
  const acme = {
    sentinels: ['SENTINEL-ACME-TOKEN'],
    refs: { story: 'ACME-1', nonStory: 'ACME-1', missing: 'ACME-9' },
    nonStoryReason: 'story-not-a-story',
    casesCount: 2,
    q11: { reason: 'missing-artifact-type', spec: (r) => ({ ...acme.spec(r), artifactType: undefined }) },
    project(dir) { fs.writeFileSync(path.join(dir, '.env'), 'ACME_TOKEN=SENTINEL-ACME-TOKEN\n'); },
    spec: (r) => ({
      storyId: r.story, artifactType: 'Check',
      cases: [
        { title: 'one', steps: [{ type: 'action', text: 'a' }] },
        { title: 'two', steps: [{ type: 'validate', text: 'b', expected: 'c' }] },
      ],
    }),
    isWrite: (c) => c.kind === 'write',
    inMemory(scenario) {
      const calls = []; let writes = 0; let n = 0;
      const failAt = scenario && scenario.failWriteAt;
      const adapter = {
        name: 'acme', config: {}, capabilities: {},
        async getItem(id) {
          calls.push({ kind: 'read', op: 'getItem', id });
          if (scenario === 'story-missing') throw new Error(`item ${id} not found`);
          return { id, kind: scenario === 'non-story' ? 'bug' : 'story', title: 'An acme story' };
        },
        async create(spec, { execute }) {
          if (!execute) return { method: 'POST', url: 'acme://items', body: spec };
          writes += 1; calls.push({ kind: 'write', op: 'create', title: spec.title });
          if (failAt && writes === failAt) throw new Error('acme refused the write');
          return { id: `ACME-${100 + (++n)}`, url: `acme://items/${100 + n}` };
        },
      };
      return { adapter, calls };
    },
  };
  const strategy = {
    provider: 'acme',
    async readStory(adapter, id) {
      const it = await adapter.getItem(id);
      if (it.kind !== 'story') return { code: 1, out: { ok: false, error: { message: `${id} is not a story` } } };
      return { code: 0, out: { ok: true, story: { id: it.id, type: 'story', title: it.title, url: `acme://items/${it.id}` } } };
    },
    async validate(adapter, spec) {
      const blocked = []; const validation = {};
      try {
        const it = await adapter.getItem(spec.storyId);
        validation.story = { id: it.id, type: it.kind };
        if (it.kind !== 'story') blocked.push({ reason: 'story-not-a-story', story: spec.storyId, message: 'not a story' });
      } catch (e) { blocked.push({ reason: 'story-not-found', story: spec.storyId, message: e.message }); }
      if (!spec.artifactType) blocked.push({ reason: 'missing-artifact-type', message: 'the user picks the artifact type' });
      return { blocked, validation, cacheInfo: null, cacheStale: false, ctx: { storyRef: spec.storyId } };
    },
    async listCases(adapter, storyRef) {
      const it = await adapter.getItem(storyRef);
      return {
        story: { id: it.id, title: it.title, url: `acme://items/${it.id}` },
        cases: ['ACME-201', 'ACME-202'].map((id) => ({ id, title: `case ${id}`, state: 'open', type: 'Check', via: 'link:acme', url: `acme://items/${id}`, steps: [{ type: 'action', text: 'step' }] })),
      };
    },
    async plan(adapter, spec) {
      const out = [];
      for (const c of spec.cases) {
        const d = await adapter.create({ title: c.title }, { execute: false });
        out.push({ step: 'create-item', title: c.title, describe: `${d.method} ${d.url}`, request: d });
      }
      return out;
    },
    intents(adapter, spec, ctx, created) {
      return spec.cases.map((c) => ({
        step: 'create-item', describe: `create ${c.title}`,
        run: async () => { const r = await adapter.create({ title: c.title }, { execute: true }); created.push({ id: r.id, url: r.url, title: c.title }); return r; },
      }));
    },
  };
  return { acme, strategy };
}

(async () => {
  await test('a registered provider with no fixture fails the suite (the check names it)', async () => {
    assert.deepStrictEqual(missingFixtures(defaultRegistry), [], 'every registered provider has a fixture');
    const withStray = createRegistry({
      ado: defaultRegistry.get('ado'), jira: defaultRegistry.get('jira'),
      zzz: { provider: 'zzz', readStory() {}, validate() {}, plan() {}, intents() {} },
    });
    assert.deepStrictEqual(missingFixtures(withStray), ['zzz']);
  });

  // Registered providers: no hand-maintained list.
  for (const key of defaultRegistry.providers()) {
    const file = path.join(__dirname, 'conformance', `${key}.fixture.js`);
    if (!fs.existsSync(file)) continue; // reported by the test above
    await conformance(key, defaultRegistry.get(key), require(file), defaultRegistry);
  }

  // A synthetic third provider through the same checks and the unmodified spine.
  const { acme, strategy } = acmeFixture();
  const registry = createRegistry({ acme: strategy });
  await conformance('acme', strategy, acme, registry);

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
