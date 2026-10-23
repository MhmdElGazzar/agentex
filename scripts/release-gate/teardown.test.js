'use strict';
// Unit tests for the release-gate teardown orchestrator.
// Run: node scripts/release-gate/teardown.test.js — fully offline: the tracker
// adapter is INJECTED (fake with call recording); the CLI case runs sentinel
// mode, where only execute:false descriptors are composed (zero network).
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const gl = require('./gate-ledger.js');
const { runTeardown } = require('./teardown.js');
const { TrackerError } = require('../lib/tracker/errors.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

for (const k of Object.keys(process.env)) if (k.startsWith('AZURE_')) delete process.env[k];

const CLI = path.join(__dirname, 'teardown.js');
const PAT = 'EVAL_SENTINEL_PAT_teardown1';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-td-')); }

// A throwaway project with a ledger, a gate log, and a sentinel .env.
function throwaway(mode, entries) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '.env'),
    `AZURE_PAT=${PAT}\nAZURE_URL=https://dev.azure.com/exampleorg\nAZURE_PROJECT=Sample Project\n`);
  const ledgerFile = path.join(dir, '.agentex', 'release-gate', 'ledger.json');
  gl.openLedger(ledgerFile, mode);
  for (const e of entries) gl.recordEntry(ledgerFile, e);
  fs.writeFileSync(path.join(path.dirname(ledgerFile), 'gate.log'), 'lane log — clean\n');
  return { dir, ledgerFile };
}

// Env source for the scan — values the throwaway also uses.
function envSource() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '.env'), `AZURE_PAT=${PAT}\n`);
  return dir;
}

function fakeAdapter({ failIds = [] } = {}) {
  const calls = [];
  return {
    calls,
    async deleteWorkItem(id, { execute = false } = {}) {
      calls.push({ id: Number(id), execute });
      if (execute && failIds.includes(Number(id))) throw new Error('HTTP 500 — delete failed');
      const url = `https://dev.azure.com/exampleorg/Sample%20Project/_apis/wit/workitems/${Number(id)}?api-version=7.1`;
      return execute ? { id: Number(id) } : { op: 'deleteWorkItem', method: 'DELETE', url, headers: { authorization: '<Basic ***, not printed>' } };
    },
  };
}

(async () => {
  await test('live: deletable ids deleted, Test Cases never delete-attempted → exit 3 (waivable), folder removed', async () => {
    const { dir } = throwaway('live', [
      { step: 'story', describe: 'd', type: 'User Story', id: 1 },
      { step: 'task', describe: 'd', type: 'Task', id: 2 },
      { step: 'case-1', describe: 'd', type: 'Test Case', id: 3 },
    ]);
    const adapter = fakeAdapter();
    const r = await runTeardown({ dir, adapter, runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 3);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(adapter.calls, [{ id: 1, execute: true }, { id: 2, execute: true }], 'the Test Case id is never delete-attempted');
    assert.strictEqual(r.projectRemoved, true);
    assert.ok(!fs.existsSync(dir), 'throwaway folder gone');
    const surviving = JSON.parse(fs.readFileSync(path.join(r.survivingDir, 'ledger.json'), 'utf8'));
    assert.deepStrictEqual(surviving.entries.map((e) => e.disposition), ['deleted', 'deleted', 'undeletable-standard']);
    assert.ok(fs.existsSync(path.join(r.survivingDir, 'gate.log')), 'gate log survives beside the ledger');
  });

  await test('live: everything deletable and deleted → exit 0', async () => {
    const { dir } = throwaway('live', [
      { step: 'story', describe: 'd', type: 'User Story', id: 1 },
      { step: 'bug', describe: 'd', type: 'Bug', id: 4 },
    ]);
    const r = await runTeardown({ dir, adapter: fakeAdapter(), runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 0);
    assert.strictEqual(r.check.deleted, 2);
  });

  await test('live: a failed delete stays non-terminal with the reason → exit 1 FAIL, folder KEPT as evidence', async () => {
    const { dir } = throwaway('live', [
      { step: 'story', describe: 'd', type: 'User Story', id: 1 },
      { step: 'bug', describe: 'd', type: 'Bug', id: 4 },
    ]);
    const r = await runTeardown({ dir, adapter: fakeAdapter({ failIds: [4] }), runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 1);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.projectRemoved, false);
    assert.ok(fs.existsSync(dir), 'throwaway folder kept on FAIL');
    const surviving = JSON.parse(fs.readFileSync(path.join(r.survivingDir, 'ledger.json'), 'utf8'));
    const bug = surviving.entries.find((e) => e.step === 'bug');
    assert.strictEqual(bug.disposition, 'pending');
    assert.match(bug.reason, /delete failed/);
  });

  await test('sentinel: only execute:false descriptors are composed (no destroy anywhere), exit 0 without test cases', async () => {
    const { dir } = throwaway('sentinel', [
      { step: 'story', describe: 'd', type: 'User Story', id: 90001 },
      { step: 'task', describe: 'd', type: 'Task' }, // descriptor-only, no fixture id
    ]);
    const adapter = fakeAdapter();
    const r = await runTeardown({ dir, adapter, runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.deepStrictEqual(adapter.calls, [{ id: 90001, execute: false }], 'descriptor composed only where a fixture id exists; nothing executed');
    assert.strictEqual(r.projectRemoved, true);
  });

  await test('sentinel: Test Case entries still classified undeletable-standard → exit 3 exercised offline', async () => {
    const { dir } = throwaway('sentinel', [
      { step: 'story', describe: 'd', type: 'User Story', id: 90001 },
      { step: 'case-1', describe: 'd', type: 'Test Case' },
    ]);
    const r = await runTeardown({ dir, adapter: fakeAdapter(), runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 3);
    assert.deepStrictEqual(r.check.undeletableStandard.map((e) => e.step), ['case-1']);
  });

  await test('live: several Test Cases sharing one step (distinct ids) each reach undeletable-standard → exit 3, all ids surfaced', async () => {
    const { dir } = throwaway('live', [
      { step: 'story', describe: 'd', type: 'User Story', id: 1 },
      { step: 'design-test-cases', describe: 'TC 1', type: 'Test Case', id: 31 },
      { step: 'design-test-cases', describe: 'TC 2', type: 'Test Case', id: 32 },
    ]);
    const adapter = fakeAdapter();
    const r = await runTeardown({ dir, adapter, runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 3, JSON.stringify(r.check));
    assert.deepStrictEqual(adapter.calls, [{ id: 1, execute: true }], 'no Test Case id is ever delete-attempted');
    assert.deepStrictEqual(r.check.undeletableStandard.map((e) => e.id), [31, 32], 'each duplicate-step Test Case is surfaced');
    const surviving = JSON.parse(fs.readFileSync(path.join(r.survivingDir, 'ledger.json'), 'utf8'));
    assert.deepStrictEqual(surviving.entries.map((e) => e.disposition), ['deleted', 'undeletable-standard', 'undeletable-standard']);
  });

  await test('live: deletable entries sharing one step (distinct ids) are each deleted → exit 0', async () => {
    const { dir } = throwaway('live', [
      { step: 'file-bugs', describe: 'bug 1', type: 'Bug', id: 41 },
      { step: 'file-bugs', describe: 'bug 2', type: 'Bug', id: 42 },
    ]);
    const adapter = fakeAdapter();
    const r = await runTeardown({ dir, adapter, runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r.check));
    assert.deepStrictEqual(adapter.calls, [{ id: 41, execute: true }, { id: 42, execute: true }]);
    assert.strictEqual(r.check.deleted, 2, 'both duplicate-step ids carry their own deleted disposition');
  });

  await test('a secret in a surviving artifact fails the teardown (exit 1) and the folder is kept', async () => {
    const { dir, ledgerFile } = throwaway('sentinel', [
      { step: 'story', describe: 'd', type: 'User Story' },
    ]);
    fs.writeFileSync(path.join(path.dirname(ledgerFile), 'gate.log'), `oops: ${PAT}\n`);
    const r = await runTeardown({ dir, adapter: fakeAdapter(), runsDir: path.join(tmp(), 'runs'), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 1);
    assert.strictEqual(r.scan.ok, false);
    assert.strictEqual(r.projectRemoved, false);
    assert.ok(fs.existsSync(dir));
  });

  await test('CLI: sentinel run with the real adapter — offline, one JSON line, exit 3, no PAT printed', async () => {
    const { dir } = throwaway('sentinel', [
      { step: 'story', describe: 'd', type: 'User Story', id: 90001 },
      { step: 'case-1', describe: 'd', type: 'Test Case' },
    ]);
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AZURE_')) delete env[k];
    const r = spawnSync(process.execPath,
      [CLI, dir, '--runs-dir', path.join(tmp(), 'runs'), '--env-from', envSource()],
      { encoding: 'utf8', env });
    assert.strictEqual(r.status, 3, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout.trim());
    assert.strictEqual(out.mode, 'sentinel');
    assert.strictEqual(out.projectRemoved, true);
    assert.ok(!(r.stdout + r.stderr).includes(PAT), 'PAT never printed');
  });

  await test('missing ledger → exit 2 usage error, nothing deleted', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
    const env = { ...process.env };
    const r = spawnSync(process.execPath, [CLI, dir, '--env-from', envSource()], { encoding: 'utf8', env });
    assert.strictEqual(r.status, 2, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(dir, 'keep.txt')));
  });

  // ════ associated suite entries (skill-consolidation-foundation WP-14) ════
  function suiteAdapter({ fail = false, badDescriptor = null } = {}) {
    const a = fakeAdapter();
    a.removals = [];
    a.removeCaseFromSuite = async (planId, suiteId, ids, { execute = false } = {}) => {
      a.removals.push({ planId, suiteId, ids: [...ids], execute });
      if (!execute) {
        return badDescriptor || { op: 'removeCaseFromSuite', method: 'DELETE', url: `https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/Plans/${planId}/Suites/${suiteId}/TestCase?testCaseIds=${ids.join('%2C')}&api-version=7.1` };
      }
      if (fail) throw new Error('removeCaseFromSuite failed: test case(s) 77 are still in suite 4 on re-read');
      return { ids, removed: ids, notMembers: [] };
    };
    return a;
  }
  const entry = (id, suiteId = 4) => ({ step: 'suite-add', describe: `add TC ${id}`, kind: 'associated', type: 'suite-entry', id, planId: 3, suiteId });

  await test('live: suite entries are removed as associations (grouped per suite), never deleted as work items → removed, exit 0', async () => {
    const { dir } = throwaway('live', [entry(77), entry(78), entry(79, 5), { step: 'fixture-story', describe: 'story', type: 'User Story', id: 900 }]);
    const a = suiteAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.deepStrictEqual(a.removals.map((x) => [x.suiteId, x.ids, x.execute]), [[4, [77, 78], true], [5, [79], true]]);
    assert.deepStrictEqual(a.calls.map((c) => c.id), [900], 'deleteWorkItem only for the created story — never for a suite entry');
    assert.strictEqual(r.check.associationsRemoved, 3);
    assert.strictEqual(r.projectRemoved, true);
  });

  await test('live: a test case that is both a created Test Case and a suite entry — association removed, the case left undeletable-standard', async () => {
    const { dir } = throwaway('live', [{ step: 'tc', describe: 'tc', type: 'Test Case', id: 77 }, entry(77)]);
    const a = suiteAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 3, JSON.stringify(r));
    assert.strictEqual(a.removals.length, 1);
    assert.strictEqual(a.calls.length, 0, 'the Test Case is never delete-attempted');
    const l = gl.readLedger(path.join(r.survivingDir, 'ledger.json'));
    assert.deepStrictEqual(l.entries.map((e) => [e.kind, e.disposition]), [['created', 'undeletable-standard'], ['associated', 'removed']]);
  });

  await test('live: a failed association removal stays pending with the reason → exit 1 FAIL, folder kept', async () => {
    const { dir } = throwaway('live', [entry(77)]);
    const r = await runTeardown({ dir, adapter: suiteAdapter({ fail: true }), runsDir: tmp(), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 1, JSON.stringify(r));
    assert.deepStrictEqual(r.check.nonTerminal.map((x) => [x.kind, x.id, x.disposition]), [['associated', 77, 'pending']]);
    assert.strictEqual(r.projectRemoved, false);
    const l = gl.readLedger(path.join(dir, '.agentex', 'release-gate', 'ledger.json'));
    assert.match(l.entries[0].reason, /still in suite 4/);
  });

  await test('sentinel: the removal descriptor is composed and asserted DELETE on the TestCase route — no destroy, no work-item route; nothing sent', async () => {
    const { dir } = throwaway('sentinel', [entry(77)]);
    const a = suiteAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: envSource() });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.deepStrictEqual(a.removals.map((x) => x.execute), [false]);
    for (const bad of [
      { op: 'x', method: 'DELETE', url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/wit/workitems/77?api-version=7.1' },
      { op: 'x', method: 'DELETE', url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/Plans/3/Suites/4/TestCase?testCaseIds=77&destroy=true' },
      { op: 'x', method: 'POST', url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/Plans/3/Suites/4/TestCase?testCaseIds=77' },
    ]) {
      const t = throwaway('sentinel', [entry(77)]);
      await assert.rejects(runTeardown({ dir: t.dir, adapter: suiteAdapter({ badDescriptor: bad }), runsDir: tmp(), envFromDir: envSource() }), /removal descriptor/);
    }
  });

  // ════ test-artifact routing, pool rows, scrubbed reasons (release-gate-story-spec-lane, AC3/AC5) ════
  const POOL = { projectBinding: 'b', testCaseIds: [501, 502], suite: { planId: 30, suiteId: 31 } };
  const poolFile = (pool = POOL) => { const f = path.join(tmp(), 'pool.json'); fs.writeFileSync(f, JSON.stringify(pool)); return f; };
  const fullEnvSource = () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, '.env'), `AZURE_PAT=${PAT}\nAZURE_URL=https://dev.azure.com/exampleorg\nAZURE_PROJECT=Sample Project\n`);
    return dir;
  };
  function artifactAdapter({ failPlan = null, failSuite = null, missing = [], serverLike = false } = {}) {
    const a = fakeAdapter();
    a.log = [];
    a.deleteTestSuite = async (planId, suiteId, { execute = false } = {}) => {
      a.log.push(`suite:${planId}/${suiteId}:${execute}`);
      if (!execute) return { op: 'deleteTestSuite', method: 'DELETE', url: `https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/Plans/${planId}/suites/${suiteId}?api-version=7.1` };
      if (serverLike) { const e = new Error('Server refuses'); e.exitCode = 2; e.reason = 'not-services'; throw e; }
      if (failSuite) throw failSuite;
      return { id: suiteId, planId, deleted: true };
    };
    a.deleteTestPlan = async (planId, { execute = false } = {}) => {
      a.log.push(`plan:${planId}:${execute}`);
      if (!execute) return { op: 'deleteTestPlan', method: 'DELETE', url: `https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/plans/${planId}?api-version=7.1` };
      if (failPlan) throw failPlan;
      return { id: planId, deleted: true };
    };
    const wi = a.deleteWorkItem;
    a.deleteWorkItem = async (id, o) => { a.log.push(`wi:${id}:${o && o.execute}`); return wi(id, o); };
    a.getWorkItem = async (id) => { a.log.push(`get:${id}`); if (missing.includes(Number(id))) throw new Error('404'); return { id: Number(id) }; };
    return a;
  }
  const routingEntries = () => [
    { step: 'pool-case', describe: 'd', kind: 'reused', type: 'Test Case', id: 501 },
    { step: 'pool-case', describe: 'd', kind: 'reused', type: 'Test Case', id: 502 },
    { step: 'plan', describe: 'd', type: 'Test Plan', id: 30, disposition: 'kept-pool' },
    { step: 'suite', describe: 'd', type: 'Test Suite', id: 31, disposition: 'kept-pool' },
    { step: 'story', describe: 'd', type: 'User Story', id: 1 },
    { step: 'req-suite', describe: 'd', type: 'Test Suite', id: 41, planId: 30 },
    { step: 'gate-plan', describe: 'd', type: 'Test Plan', id: 32 },
    { step: 'run', describe: 'd', type: 'Test Run', id: 700 },
    { step: 'case-1', describe: 'd', type: 'Test Case', id: 3 },
  ];

  await test('AC5 live: suites before plans before work items; no test artifact reaches deleteWorkItem; reused/kept get no request; run + case undeletable; pool re-read after the deletes', async () => {
    const { dir } = throwaway('live', routingEntries());
    const a = artifactAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: fullEnvSource(), poolFile: poolFile() });
    assert.strictEqual(r.exitCode, 3, JSON.stringify(r));
    assert.deepStrictEqual(a.log, ['suite:30/41:true', 'plan:32:true', 'wi:1:true', 'get:501', 'get:502']);
    const l = gl.readLedger(path.join(r.survivingDir, 'ledger.json'));
    assert.deepStrictEqual(l.entries.map((e) => `${e.id}:${e.disposition}`),
      ['501:reused-pool', '502:reused-pool', '30:kept-pool', '31:kept-pool', '1:deleted', '41:deleted', '32:deleted', '700:undeletable-standard', '3:undeletable-standard']);
    assert.match(l.entries[7].reason, /run delete is permanent/);
    assert.strictEqual(r.check.reused, 2);
    assert.strictEqual(r.check.keptPool, 2);
    assert.deepStrictEqual(r.check.undeletableStandard.map((e) => e.id), [700, 3]);
    assert.strictEqual(r.poolCheck.ok, true);
    assert.strictEqual(r.projectRemoved, true);
  });

  await test('AC5: a pool Test Case missing after a plan/suite delete FAILs, named; folder kept', async () => {
    const { dir } = throwaway('live', routingEntries());
    const r = await runTeardown({ dir, adapter: artifactAdapter({ missing: [502] }), runsDir: tmp(), envFromDir: fullEnvSource(), poolFile: poolFile() });
    assert.strictEqual(r.exitCode, 1);
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(r.poolCheck, { ran: true, ok: false, missing: [502] });
    assert.strictEqual(r.projectRemoved, false);
  });

  await test('AC5: no suite/plan delete attempted -> no pool re-read (nothing to re-prove)', async () => {
    const { dir } = throwaway('live', [{ step: 'pool-case', describe: 'd', kind: 'reused', type: 'Test Case', id: 501 }]);
    const a = artifactAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: fullEnvSource(), poolFile: poolFile() });
    assert.strictEqual(r.exitCode, 0, JSON.stringify(r));
    assert.deepStrictEqual(a.log, []);
    assert.strictEqual(r.poolCheck.ran, false);
  });

  await test('AC5: reused / kept-pool rows with no pool, or a mismatching one, are non-terminal -> exit 1', async () => {
    const { dir } = throwaway('live', routingEntries().slice(0, 4));
    const r = await runTeardown({ dir, adapter: artifactAdapter(), runsDir: tmp(), envFromDir: fullEnvSource() });
    assert.strictEqual(r.exitCode, 1, JSON.stringify(r.check));
    assert.deepStrictEqual(r.check.nonTerminal.map((x) => x.id).sort(), [30, 31, 501, 502]);
    const t = throwaway('live', routingEntries().slice(0, 4));
    const r2 = await runTeardown({ dir: t.dir, adapter: artifactAdapter(), runsDir: tmp(), envFromDir: fullEnvSource(), poolFile: poolFile({ testCaseIds: [501], suite: { planId: 30, suiteId: 99 } }) });
    assert.strictEqual(r2.exitCode, 1);
    assert.deepStrictEqual(r2.check.nonTerminal.map((x) => x.id).sort(), [31, 502]);
  });

  await test('AC5: Azure DevOps Server (refused delete) -> undeletable-standard, waivable, never pending', async () => {
    const { dir } = throwaway('live', [{ step: 'req-suite', describe: 'd', type: 'Test Suite', id: 41, planId: 30 }]);
    const r = await runTeardown({ dir, adapter: artifactAdapter({ serverLike: true }), runsDir: tmp(), envFromDir: fullEnvSource() });
    assert.strictEqual(r.exitCode, 3, JSON.stringify(r));
    const l = gl.readLedger(path.join(r.survivingDir, 'ledger.json'));
    assert.strictEqual(l.entries[0].disposition, 'undeletable-standard');
    assert.match(l.entries[0].reason, /permanent/);
  });

  await test('AC5: a Test Suite row with no planId cannot be deleted -> pending with the cause (never guessed)', async () => {
    const { dir } = throwaway('live', [{ step: 'req-suite', describe: 'd', type: 'Test Suite', id: 41 }]);
    const a = artifactAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: fullEnvSource() });
    assert.strictEqual(r.exitCode, 1);
    assert.deepStrictEqual(a.log, []);
    const l = gl.readLedger(path.join(dir, '.agentex', 'release-gate', 'ledger.json'));
    assert.match(l.entries[0].reason, /planId/);
  });

  await test('R3: a plain created/pending row for the pool\'s own plan or suite is refused loudly, no delete request, exit 1', async () => {
    for (const mode of ['live', 'sentinel']) {
      const { dir } = throwaway(mode, [
        { step: 'own-suite', describe: 'd', type: 'Test Suite', id: 31, planId: 30 },
        { step: 'own-plan', describe: 'd', type: 'Test Plan', id: 30 },
        { step: 'other-suite', describe: 'd', type: 'Test Suite', id: 41, planId: 30 },
      ]);
      const a = artifactAdapter();
      const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: fullEnvSource(), poolFile: poolFile() });
      assert.strictEqual(r.exitCode, 1, `${mode}: ${JSON.stringify(r.check)}`);
      assert.ok(!a.log.some((x) => x.startsWith('suite:30/31') || x.startsWith('plan:30:')), `${mode}: ${a.log}`);
      assert.deepStrictEqual(r.check.nonTerminal.map((x) => x.id).sort(), [30, 31]);
      const l = gl.readLedger(path.join(dir, '.agentex', 'release-gate', 'ledger.json'));
      assert.match(l.entries[0].reason, /pool's own Test Suite \(id 31\)/);
      assert.match(l.entries[1].reason, /pool's own Test Plan \(id 30\)/);
      assert.strictEqual(l.entries[0].disposition, 'pending');
    }
  });

  await test('AC3 regression: phase-2 shape (Test Plan delete answered 400 with the org URL) leaves a finalized ledger with 0 scan hits and no URL in any reason', async () => {
    const { dir } = throwaway('live', [{ step: 'gate-plan', describe: 'd', type: 'Test Plan', id: 32 }]);
    const err = new TrackerError({
      op: 'deleteTestPlan', status: 400,
      url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/plans/32?api-version=7.1',
      serverMessage: 'Cannot delete plan in project Sample Project of exampleorg at https://dev.azure.com/exampleorg/Sample%20Project/x',
    });
    const r = await runTeardown({ dir, adapter: artifactAdapter({ failPlan: err }), runsDir: tmp(), envFromDir: fullEnvSource() });
    assert.strictEqual(r.exitCode, 1);
    assert.strictEqual(r.scan.ok, true, JSON.stringify(r.scan));
    assert.strictEqual(r.scan.hits.length, 0);
    const text = fs.readFileSync(path.join(r.survivingDir, 'ledger.json'), 'utf8');
    assert.ok(!/https?:\/\//.test(text), text);
    assert.ok(!text.includes('exampleorg') && !text.includes('Sample Project') && !text.includes('Sample%20Project') && !text.includes('%20'), text);
    const [e] = JSON.parse(text).entries;
    assert.strictEqual(e.disposition, 'pending');
    assert.match(e.reason, /^delete failed: deleteTestPlan HTTP 400 — /);
    // the independent backstop agrees
    const { scanSecrets } = require('./scan-secrets.js');
    assert.strictEqual(scanSecrets({ targets: [r.survivingDir], envFromDir: fullEnvSource() }).hits.length, 0);
  });

  await test('AC5 sentinel: testplan-route DELETE descriptors asserted, nothing sent; reused/kept get none; a wit/workitems or destroy descriptor is rejected', async () => {
    const { dir } = throwaway('sentinel', [
      { step: 'pool-case', describe: 'd', kind: 'reused', type: 'Test Case', id: 501 },
      { step: 'plan', describe: 'd', type: 'Test Plan', id: 30, disposition: 'kept-pool' },
      { step: 'req-suite', describe: 'd', type: 'Test Suite', id: 41, planId: 30 },
      { step: 'gate-plan', describe: 'd', type: 'Test Plan', id: 32 },
      { step: 'run', describe: 'd', type: 'Test Run', id: 700 },
    ]);
    const a = artifactAdapter();
    const r = await runTeardown({ dir, adapter: a, runsDir: tmp(), envFromDir: fullEnvSource(), poolFile: poolFile() });
    assert.deepStrictEqual(a.log, ['suite:30/41:false', 'plan:32:false']);
    assert.strictEqual(r.exitCode, 3, JSON.stringify(r));
    for (const bad of [
      { op: 'x', method: 'DELETE', url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/wit/workitems/41?api-version=7.1' },
      { op: 'x', method: 'DELETE', url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/plans/32?destroy=true' },
      { op: 'x', method: 'POST', url: 'https://dev.azure.com/exampleorg/Sample%20Project/_apis/testplan/plans/32' },
    ]) {
      const t = throwaway('sentinel', [{ step: 'gate-plan', describe: 'd', type: 'Test Plan', id: 32 }]);
      const b = artifactAdapter(); b.deleteTestPlan = async () => bad;
      await assert.rejects(runTeardown({ dir: t.dir, adapter: b, runsDir: tmp(), envFromDir: fullEnvSource() }), /structurally forbidden/);
    }
  });

  await test('CLI --pool: a sentinel run with reused + kept rows settles against the pool file (exit 0), a wrong pool fails (exit 1)', async () => {
    const entries = routingEntries().slice(0, 4);
    const run = (pool) => {
      const { dir } = throwaway('sentinel', entries);
      const env = { ...process.env };
      for (const k of Object.keys(env)) if (k.startsWith('AZURE_')) delete env[k];
      return spawnSync(process.execPath, [CLI, dir, '--runs-dir', path.join(tmp(), 'runs'), '--env-from', envSource(), '--pool', pool], { encoding: 'utf8', env });
    };
    const good = run(poolFile());
    assert.strictEqual(good.status, 0, good.stdout + good.stderr);
    assert.strictEqual(JSON.parse(good.stdout.trim()).check.keptPool, 2);
    assert.strictEqual(run(poolFile({ testCaseIds: [], suite: {} })).status, 1);
    assert.strictEqual(run(path.join(tmp(), 'missing.json')).status, 2);
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
