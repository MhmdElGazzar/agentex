'use strict';
// Unit tests for the release-gate teardown ledger.
// Run: node scripts/release-gate/gate-ledger.test.js — fully offline.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  openLedger, readLedger, recordEntry, setDisposition, checkLedger, finalizeLedger,
  defaultRunsDir, sanitizeEntry, redactReason,
} = require('./gate-ledger.js');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'agentex-ledger-')); }
function ledgerIn(dir, mode = 'live') {
  const file = path.join(dir, '.agentex', 'release-gate', 'ledger.json');
  openLedger(file, mode);
  return file;
}
const CLI = path.join(__dirname, 'gate-ledger.js');

(async () => {
  await test('open creates {run, mode, entries: []} with parent dirs; run is an ISO timestamp', async () => {
    const file = ledgerIn(tmp(), 'sentinel');
    const l = readLedger(file);
    assert.strictEqual(l.mode, 'sentinel');
    assert.deepStrictEqual(l.entries, []);
    assert.ok(!Number.isNaN(Date.parse(l.run)), `run parses as a date: ${l.run}`);
  });

  await test('open refuses to overwrite an existing ledger (fail closed)', async () => {
    const file = ledgerIn(tmp());
    assert.throws(() => openLedger(file, 'live'), /exists/i);
  });

  await test('record appends a created entry; live mode defaults status done + disposition pending', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'fixture-story', describe: 'Create fixture User Story (Arabic)', type: 'User Story', id: 12345 });
    const [e] = readLedger(file).entries;
    assert.deepStrictEqual(e, {
      step: 'fixture-story', describe: 'Create fixture User Story (Arabic)',
      kind: 'created', type: 'User Story', id: 12345, status: 'done', disposition: 'pending',
    });
  });

  await test('record in sentinel mode defaults status descriptor-only + disposition not-attempted', async () => {
    const file = ledgerIn(tmp(), 'sentinel');
    recordEntry(file, { step: 'fixture-story', describe: 'Create fixture User Story (Arabic)', type: 'User Story' });
    const [e] = readLedger(file).entries;
    assert.strictEqual(e.status, 'descriptor-only');
    assert.strictEqual(e.disposition, 'not-attempted');
    assert.ok(!('id' in e), 'no id in a descriptor-only entry unless given');
  });

  await test('record strips every url field, however deep (never-name rule: ADO URLs embed the org)', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, {
      step: 's', describe: 'd', type: 'Bug', id: 7,
      url: 'https://dev.azure.com/some-org/x', extra: { url: 'https://dev.azure.com/some-org/y', keep: 1 },
    });
    const [e] = readLedger(file).entries;
    assert.ok(!JSON.stringify(e).includes('url'), JSON.stringify(e));
    assert.strictEqual(e.extra.keep, 1);
    // sanitizeEntry is the exported form of the same guarantee
    assert.deepStrictEqual(sanitizeEntry({ a: { URL: 'x' }, url: 'y', b: 2 }), { a: {}, b: 2 });
  });

  await test('disposition marks an entry terminal by id, with a reason', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'story', describe: 'd', type: 'User Story', id: 1 });
    recordEntry(file, { step: 'case-1', describe: 'd', type: 'Test Case', id: 2 });
    setDisposition(file, { id: 1, disposition: 'deleted' });
    setDisposition(file, { id: 2, disposition: 'undeletable-standard', reason: 'ADO has no standard delete for test artifacts' });
    const [a, b] = readLedger(file).entries;
    assert.strictEqual(a.disposition, 'deleted');
    assert.strictEqual(b.disposition, 'undeletable-standard');
    assert.match(b.reason, /standard delete/);
    assert.throws(() => setDisposition(file, { id: 99, disposition: 'deleted' }), /no ledger entry/i);
  });

  await test('disposition by step only addresses id-less entries — an id-bearing entry needs its id', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'design-test-cases', describe: 'TC with id', type: 'Test Case', id: 101 });
    recordEntry(file, { step: 'design-test-cases', describe: 'descriptor-only TC', type: 'Test Case' });
    setDisposition(file, { step: 'design-test-cases', disposition: 'undeletable-standard', reason: 'r' });
    const [withId, idless] = readLedger(file).entries;
    assert.strictEqual(idless.disposition, 'undeletable-standard', 'step fallback lands on the id-less entry');
    assert.strictEqual(withId.disposition, 'pending', 'the id-bearing entry is untouched by step addressing');
    recordEntry(file, { step: 'solo', describe: 'd', type: 'Bug', id: 7 });
    assert.throws(() => setDisposition(file, { step: 'solo', disposition: 'deleted' }), /no ledger entry/i,
      'an entry that carries an id is never matched by step (first-match-wins bug gone)');
  });

  await test('duplicate step names with distinct ids each get their own disposition (several Test Cases from one /design-test)', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'design-test-cases', describe: 'TC 1', type: 'Test Case', id: 101 });
    recordEntry(file, { step: 'design-test-cases', describe: 'TC 2', type: 'Test Case', id: 102 });
    setDisposition(file, { id: 101, disposition: 'undeletable-standard', reason: 'r' });
    setDisposition(file, { id: 102, disposition: 'undeletable-standard', reason: 'r' });
    const [a, b] = readLedger(file).entries;
    assert.strictEqual(a.disposition, 'undeletable-standard');
    assert.strictEqual(b.disposition, 'undeletable-standard');
    const r = checkLedger(file);
    assert.strictEqual(r.exitCode, 3);
    assert.deepStrictEqual(r.undeletableStandard.map((e) => e.id), [101, 102]);
  });

  await test('check: every created id deleted → ok, exit 0', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'story', describe: 'd', type: 'User Story', id: 1 });
    setDisposition(file, { id: 1, disposition: 'deleted' });
    const r = checkLedger(file);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.exitCode, 0);
    assert.strictEqual(r.created, 1);
    assert.strictEqual(r.deleted, 1);
  });

  await test('check: terminal but undeletable-standard present → waivable, exit 3, ids surfaced', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'story', describe: 'd', type: 'User Story', id: 1 });
    recordEntry(file, { step: 'case-1', describe: 'd', type: 'Test Case', id: 2 });
    setDisposition(file, { id: 1, disposition: 'deleted' });
    setDisposition(file, { id: 2, disposition: 'undeletable-standard', reason: 'r' });
    const r = checkLedger(file);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.exitCode, 3);
    assert.deepStrictEqual(r.undeletableStandard, [{ step: 'case-1', type: 'Test Case', id: 2 }]);
  });

  await test('check: any created id non-terminal (pending / live not-attempted) → FAIL, exit 1', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'story', describe: 'd', type: 'User Story', id: 1 });
    recordEntry(file, { step: 'bug', describe: 'd', type: 'Bug', id: 2, disposition: 'not-attempted' });
    setDisposition(file, { id: 1, disposition: 'deleted' });
    const r = checkLedger(file);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.exitCode, 1);
    assert.deepStrictEqual(r.nonTerminal.map((e) => e.step), ['bug']);
  });

  await test('check: sentinel descriptor-only entries are complete without live ids (exit 0 / 3 with test cases)', async () => {
    const file = ledgerIn(tmp(), 'sentinel');
    recordEntry(file, { step: 'story', describe: 'd', type: 'User Story' });
    recordEntry(file, { step: 'task', describe: 'd', type: 'Task' });
    assert.strictEqual(checkLedger(file).exitCode, 0, 'descriptor-only + not-attempted is terminal in sentinel mode');
    recordEntry(file, { step: 'case-1', describe: 'd', type: 'Test Case' });
    setDisposition(file, { step: 'case-1', disposition: 'undeletable-standard', reason: 'r' });
    const r = checkLedger(file);
    assert.strictEqual(r.exitCode, 3, 'sentinel test-case classification still surfaces as waivable');
  });

  await test('check: a failed create with no id is terminal (nothing exists); failed WITH an id is not', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'a', describe: 'd', type: 'Bug', status: 'failed', disposition: 'not-attempted', reason: 'HTTP 400' });
    assert.strictEqual(checkLedger(file).exitCode, 0);
    recordEntry(file, { step: 'b', describe: 'd', type: 'Bug', id: 9, status: 'failed', disposition: 'not-attempted', reason: 'late throw' });
    assert.strictEqual(checkLedger(file).exitCode, 1, 'an id exists on the board → needs a terminal disposition');
  });

  await test('finalize copies the ledger dir (ledger + gate log) to <runs-dir>/<ts>/ — ts is filename-safe', async () => {
    const dir = tmp();
    const file = ledgerIn(dir, 'sentinel');
    fs.writeFileSync(path.join(path.dirname(file), 'gate.log'), 'lane log\n');
    const runsDir = path.join(tmp(), 'runs');
    const r = finalizeLedger(file, { runsDir });
    assert.ok(r.dest.startsWith(runsDir), r.dest);
    assert.ok(!path.basename(r.dest).includes(':'), 'no colons in the run dir name (Windows)');
    assert.ok(fs.existsSync(path.join(r.dest, 'ledger.json')));
    assert.ok(fs.existsSync(path.join(r.dest, 'gate.log')));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(r.dest, 'ledger.json'), 'utf8')), readLedger(file));
  });

  await test('defaultRunsDir resolves the repo root at runtime — <repo>/.claude/release-gate/runs', async () => {
    const expectedRoot = path.resolve(__dirname, '..', '..');
    assert.strictEqual(defaultRunsDir(), path.join(expectedRoot, '.claude', 'release-gate', 'runs'));
  });

  await test('CLI: open / record / disposition / check exit codes 0-3-1, one JSON line on stdout', async () => {
    const file = path.join(tmp(), 'ledger.json');
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
    assert.strictEqual(run('open', file, '--mode', 'live').status, 0);
    assert.strictEqual(run('record', file, '--step', 'story', '--describe', 'Create fixture story', '--type', 'User Story', '--id', '5').status, 0);
    let c = run('check', file);
    assert.strictEqual(c.status, 1, 'pending disposition → exit 1');
    assert.strictEqual(JSON.parse(c.stdout.trim()).ok, false);
    assert.strictEqual(run('disposition', file, '--id', '5', '--disposition', 'deleted').status, 0);
    c = run('check', file);
    assert.strictEqual(c.status, 0);
    assert.strictEqual(JSON.parse(c.stdout.trim()).deleted, 1);
    assert.strictEqual(run('record', file, '--step', 'case', '--describe', 'd', '--type', 'Test Case', '--id', '6', '--disposition', 'undeletable-standard', '--reason', 'no standard delete').status, 0);
    assert.strictEqual(run('check', file).status, 3, 'undeletable-standard present → exit 3 (waivable)');
    const bad = run('nonsense', file);
    assert.strictEqual(bad.status, 2, 'unknown command → exit 2');
  });

  // ════ kind 'associated' — suite entries (skill-consolidation-foundation WP-14) ════
  const suiteEntry = (id, extra = {}) => ({ step: 'suite-add', describe: `add TC ${id} to the gate suite`, kind: 'associated', type: 'suite-entry', id, planId: 3, suiteId: 4, ...extra });

  await test('associated entries keep planId/suiteId; terminal only when removed (or descriptor-only + not-attempted)', async () => {
    const file = ledgerIn(tmp(), 'live');
    const e = recordEntry(file, suiteEntry(77));
    assert.deepStrictEqual([e.kind, e.type, e.id, e.status, e.disposition, e.planId, e.suiteId], ['associated', 'suite-entry', 77, 'done', 'pending', 3, 4]);
    let c = checkLedger(file);
    assert.strictEqual(c.exitCode, 1, 'a pending association fails the gate');
    assert.deepStrictEqual(c.nonTerminal.map((x) => [x.kind, x.id]), [['associated', 77]]);
    assert.strictEqual(c.associationsRemoved, 0);
    setDisposition(file, { id: 77, kind: 'associated', disposition: 'removed' });
    c = checkLedger(file);
    assert.strictEqual(c.exitCode, 0, JSON.stringify(c));
    assert.strictEqual(c.associationsRemoved, 1);
    assert.strictEqual(c.associations, 1);
    const s = ledgerIn(tmp(), 'sentinel');
    recordEntry(s, suiteEntry(78));
    assert.strictEqual(checkLedger(s).exitCode, 0, 'descriptor-only + not-attempted is terminal');
  });

  await test('removed is not a terminal disposition for a created entry; deleted is not one for an association', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'fixture-story', describe: 'd', type: 'User Story', id: 5 });
    recordEntry(file, suiteEntry(6));
    setDisposition(file, { id: 5, kind: 'created', disposition: 'removed' });
    setDisposition(file, { id: 6, kind: 'associated', disposition: 'deleted' });
    const c = checkLedger(file);
    assert.strictEqual(c.exitCode, 1);
    assert.deepStrictEqual(c.nonTerminal.map((x) => x.id).sort(), [5, 6]);
  });

  await test('setDisposition kind filter: one id as a created/reused row AND a suite entry — each addressed separately', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'pool-case', describe: 'reused pool TC', kind: 'reused', type: 'Test Case', id: 77 });
    recordEntry(file, suiteEntry(77));
    setDisposition(file, { id: 77, kind: 'associated', disposition: 'removed' });
    const l = readLedger(file);
    assert.strictEqual(l.entries[0].disposition, 'reused-pool', 'the reused row is untouched (its default disposition)');
    assert.strictEqual(l.entries[1].disposition, 'removed');
    assert.throws(() => setDisposition(file, { id: 77, kind: 'created', disposition: 'deleted' }), /kind created/);
    const r = spawnSync(process.execPath, [CLI, 'disposition', file, '--id', '77', '--kind', 'reused', '--disposition', 'not-attempted'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(readLedger(file).entries[0].disposition, 'not-attempted');
  });

  // ════ kind 'reused' + kept-pool + URL scrub (release-gate-story-spec-lane, AC1-3) ════
  const POOL = { projectBinding: 'b', testCaseIds: [501, 502], suite: { planId: 30, suiteId: 31 } };
  const poolFile = (pool = POOL) => { const f = path.join(tmp(), 'pool.json'); fs.writeFileSync(f, JSON.stringify(pool)); return f; };
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

  await test('AC1: reused-pool is valid only on kind reused, and is its default; kept-pool only on created Test Plan/Test Suite', async () => {
    const file = ledgerIn(tmp(), 'live');
    const r = recordEntry(file, { step: 'pool', describe: 'pool case', kind: 'reused', type: 'Test Case', id: 501 });
    assert.strictEqual(r.kind, 'reused');
    assert.strictEqual(r.disposition, 'reused-pool');
    assert.throws(() => recordEntry(file, { step: 'x', describe: 'd', kind: 'bogus', type: 'Test Case', id: 1 }), (e) => e.exitCode === 2);
    assert.throws(() => recordEntry(file, { step: 'x', describe: 'd', type: 'Bug', id: 1, disposition: 'reused-pool' }), (e) => e.exitCode === 2);
    assert.throws(() => recordEntry(file, { step: 'x', describe: 'd', kind: 'associated', type: 'suite-entry', id: 1, disposition: 'reused-pool' }), (e) => e.exitCode === 2);
    assert.throws(() => recordEntry(file, { step: 'x', describe: 'd', type: 'Test Case', id: 1, disposition: 'kept-pool' }), (e) => e.exitCode === 2);
    assert.throws(() => recordEntry(file, { step: 'x', describe: 'd', kind: 'reused', type: 'Test Plan', id: 1, disposition: 'kept-pool' }), (e) => e.exitCode === 2);
    assert.strictEqual(recordEntry(file, { step: 'plan', describe: 'd', type: 'Test Plan', id: 30, disposition: 'kept-pool' }).disposition, 'kept-pool');
    assert.strictEqual(recordEntry(file, { step: 'suite', describe: 'd', type: 'Test Suite', id: 31, disposition: 'kept-pool' }).disposition, 'kept-pool');
    // disposition: same matrix
    recordEntry(file, { step: 'bug', describe: 'd', type: 'Bug', id: 9 });
    assert.throws(() => setDisposition(file, { id: 9, disposition: 'kept-pool' }), (e) => e.exitCode === 2);
    assert.throws(() => setDisposition(file, { id: 9, disposition: 'reused-pool' }), (e) => e.exitCode === 2);
    assert.throws(() => setDisposition(file, { id: 501, kind: 'reused', disposition: 'kept-pool' }), (e) => e.exitCode === 2);
    assert.strictEqual(setDisposition(file, { id: 30, kind: 'created', disposition: 'kept-pool' }).disposition, 'kept-pool');
    // CLI exit codes
    const f2 = path.join(tmp(), 'l.json');
    assert.strictEqual(cli('open', f2, '--mode', 'live').status, 0);
    assert.strictEqual(cli('record', f2, '--step', 's', '--describe', 'd', '--kind', 'reused', '--type', 'Test Case', '--id', '5').status, 0);
    assert.strictEqual(cli('record', f2, '--step', 's', '--describe', 'd', '--type', 'Bug', '--id', '6', '--disposition', 'reused-pool').status, 2);
    assert.strictEqual(cli('disposition', f2, '--id', '5', '--kind', 'reused', '--disposition', 'kept-pool').status, 2);
  });

  await test('AC2: checkLedger pool rule — reused terminal only when in pool.testCaseIds; kept-pool only on the bound plan/suite; no pool -> exit 1', async () => {
    const file = ledgerIn(tmp(), 'live');
    recordEntry(file, { step: 'pc', describe: 'd', kind: 'reused', type: 'Test Case', id: 501 });
    recordEntry(file, { step: 'plan', describe: 'd', type: 'Test Plan', id: 30, disposition: 'kept-pool' });
    recordEntry(file, { step: 'suite', describe: 'd', type: 'Test Suite', id: 31, disposition: 'kept-pool' });
    const ok = checkLedger(file, { pool: POOL });
    assert.strictEqual(ok.exitCode, 0, JSON.stringify(ok));
    assert.strictEqual(ok.reused, 1);
    assert.strictEqual(ok.keptPool, 2);
    assert.strictEqual(ok.created, 2);
    assert.strictEqual(ok.deleted, 0);
    assert.strictEqual(checkLedger(file).exitCode, 1, 'no pool -> non-terminal');
    assert.strictEqual(checkLedger(file, { pool: {} }).exitCode, 1);
    const bad = checkLedger(file, { pool: { testCaseIds: [999], suite: { planId: 1, suiteId: 2 } } });
    assert.strictEqual(bad.exitCode, 1);
    assert.deepStrictEqual(bad.nonTerminal.map((x) => x.id).sort(), [30, 31, 501]);
    // swapped ids: a Test Plan row equal to the suite id is not terminal
    const f2 = ledgerIn(tmp(), 'live');
    recordEntry(f2, { step: 'plan', describe: 'd', type: 'Test Plan', id: 31, disposition: 'kept-pool' });
    assert.strictEqual(checkLedger(f2, { pool: POOL }).exitCode, 1);
    // CLI
    assert.strictEqual(cli('check', file, '--pool', poolFile()).status, 0);
    assert.strictEqual(cli('check', file).status, 1);
    assert.strictEqual(cli('check', file, '--pool', path.join(tmp(), 'nope.json')).status, 2);
    // created rows still need their own terminal state alongside
    recordEntry(file, { step: 'story', describe: 'd', type: 'User Story', id: 1 });
    assert.strictEqual(checkLedger(file, { pool: POOL }).exitCode, 1);
  });

  await test('AC3: every stored string has http(s) URLs replaced by <url> (record and disposition reason), values only', async () => {
    const file = ledgerIn(tmp(), 'live');
    const e = recordEntry(file, { step: 's', describe: 'see https://dev.azure.com/someorg/Proj/_apis/x?a=1 now', type: 'Bug', id: 3, extra: { note: ['http://h/p'] } });
    assert.strictEqual(e.describe, 'see <url> now');
    assert.deepStrictEqual(e.extra.note, ['<url>']);
    const d = setDisposition(file, { id: 3, disposition: 'pending', reason: 'delete failed: HTTP 400 (https://dev.azure.com/someorg/Proj/_apis/testplan/plans/9?api-version=7.1)' });
    assert.ok(!d.reason.includes('someorg') && d.reason.includes('<url>'), d.reason);
    assert.ok(!JSON.stringify(readLedger(file)).includes('someorg'));
  });

  await test('redactReason: URLs first (no fragment survives), then needles, emails and 40+ char tokens; ids and short words untouched', async () => {
    const out = redactReason('x https://dev.azure.com/org/Sample%20Project/y org Sample%20Project a@b.example ' + 'A1b2'.repeat(12) + ' id 12345 HTTP 400', ['org', 'Sample%20Project']);
    assert.strictEqual(out, 'x <url> <redacted> <redacted> <email> <token> id 12345 HTTP 400');
  });

  console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
  process.exitCode = failures.length ? 1 : 0;
})();
