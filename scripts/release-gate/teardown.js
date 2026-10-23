'use strict';
// Release-gate teardown orchestrator (design: release-e2e-gate, decision 3/4).
//
// Reads the gate ledger from the throwaway project and settles every created
// and associated entry into a terminal disposition:
//   - associated suite entries (the suite-membership check) come FIRST — they
//     are not Test Cases: live, each suite's entries are removed as
//     ASSOCIATIONS via the tracker lib's removeCaseFromSuite (fail-closed on
//     re-read) → `removed`, a failure → `pending` + reason → gate FAIL;
//     sentinel, the removal descriptor is composed and asserted to be a DELETE
//     on the testplan TestCase route with no destroy and no work-item route.
//     No work item is ever deleted or destroyed for a suite entry;
//   - Test Cases are NEVER delete-attempted: ADO offers no standard
//     (recycle-bin) delete for test Cases — they are classified
//     `undeletable-standard` and always surfaced as a waivable finding. So are
//     Test Runs (an ADO run delete is permanent; the strictest reading of the
//     no-destroy rule leaves them in place).
//   - Test Suites and Test Plans the gate created go through the adapter's
//     deleteTestSuite / deleteTestPlan (the testplan-route soft delete on Azure
//     DevOps Services; restorable for 14 days), suites BEFORE plans, both BEFORE
//     work items. No test-artifact type ever reaches deleteWorkItem. On Azure
//     DevOps Server the adapter refuses (permanent there) → `undeletable-standard`.
//   - `reused` rows (pool Test Cases) and `created`+`kept-pool` rows (the bootstrap
//     plan/suite) get no request and no descriptor; they are terminal only when
//     the --pool file confirms them (fail closed).
//   - After any plan/suite delete, every pool Test Case id is re-read; a missing
//     one FAILs, named (poolCheck.missing).
//   - live mode: every other created id goes through the tracker lib's
//     deleteWorkItem(id, {execute:true}) — standard delete → Recycle Bin,
//     recoverable, structurally incapable of permanent destroy. A failed
//     delete keeps the entry non-terminal (pending + reason) → gate FAIL.
//   - sentinel mode: delete descriptors are composed (execute:false, zero
//     network) where a fixture id exists and asserted destroy-free; entries
//     stay `not-attempted`, which is terminal for descriptor-only writes.
//
// Then, in this order: the ledger (+ gate log) is finalized to the surviving
// runs dir, the secret scan runs over the surviving artifacts, and ONLY THEN
// is the throwaway folder removed. On any FAIL (exit 1) the folder is KEPT as
// evidence — a failed gate must stay inspectable.
//
// Every failure reason is built from op / status / serverMessage (never the
// error's own "(<url>)" tail) and the env needles (PATs, AZURE_URL, org segment,
// AZURE_PROJECT) are redacted from it; the ledger then replaces any URL left.
//
// Usage: node teardown.js <throwaway-dir> [--runs-dir <dir>] [--env-from <plugin-repo-root>] [--pool <file>]
// Output: one JSON line. Exit: 0 all deleted · 3 undeletable-standard present
// (waivable) · 1 any non-terminal id or scan hit (FAIL) · 2 usage.
const fs = require('node:fs');
const path = require('node:path');
const gl = require('./gate-ledger.js');
const { scanSecrets, loadNeedles } = require('./scan-secrets.js');
const { createAdapter } = require(path.join(__dirname, '..', 'lib', 'tracker', 'adapters', 'ado.js'));

function usageError(message) {
  const e = new Error(message);
  e.exitCode = 2;
  return e;
}

const TEST_CASE_REASON =
  'ADO has no standard (recycle-bin) delete for test artifacts — left in place, ' +
  'surfaced as a waivable finding at the owner confirmation gate; never destroyed';

const RUN_REASON = 'run delete is permanent in ADO — left in place and surfaced as a waivable finding; never destroyed';
const SERVER_REASON = 'Azure DevOps Server deletes test plans and suites permanently — left in place, surfaced as a waivable finding; never destroyed';

// A ledger-safe failure reason: op / status / serverMessage only, env needles redacted.
function reasonFor(prefix, e, needles) {
  let text;
  if (e && e.op) {
    text = `${e.op}${e.status ? ` HTTP ${e.status}` : ' failed'}${e.serverMessage ? ` — ${e.serverMessage}` : ''}`;
  } else {
    text = (e && e.message) || String(e);
  }
  text = gl.redactReason(text, needles.map(([, v]) => v));
  return `${prefix}: ${text}`;
}

const has = (id) => id !== undefined && id !== null;

async function runTeardown({ dir, adapter, runsDir, envFromDir, poolFile } = {}) {
  if (!dir) throw usageError('a throwaway project dir is required');
  let pool;
  if (poolFile !== undefined) {
    try { pool = JSON.parse(fs.readFileSync(poolFile, 'utf8')); } catch (e) { throw usageError(`cannot read the pool file: ${e.message}`); }
  }
  const ledgerFile = path.join(dir, '.agentex', 'release-gate', 'ledger.json');
  if (!fs.existsSync(ledgerFile)) throw usageError(`no gate ledger at ${ledgerFile} — nothing to account for, refusing to delete anything`);
  const ledger = gl.readLedger(ledgerFile);
  const mode = ledger.mode;
  const a = adapter || createAdapter({ cwd: dir });
  let needles = [];
  try { needles = loadNeedles(path.resolve(envFromDir || path.resolve(__dirname, '..', '..'))); } catch { needles = []; }

  // Associated suite entries first, grouped per plan/suite.
  const groups = new Map();
  for (const entry of ledger.entries.filter((e) => e.kind === 'associated' && e.disposition !== 'removed')) {
    const k = `${entry.planId}/${entry.suiteId}`;
    if (!groups.has(k)) groups.set(k, { planId: entry.planId, suiteId: entry.suiteId, ids: [] });
    groups.get(k).ids.push(entry.id);
  }
  for (const g of groups.values()) {
    if (mode === 'live') {
      try {
        await a.removeCaseFromSuite(g.planId, g.suiteId, g.ids, { execute: true });
        for (const id of g.ids) gl.setDisposition(ledgerFile, { id, kind: 'associated', disposition: 'removed' });
      } catch (e) {
        for (const id of g.ids) gl.setDisposition(ledgerFile, { id, kind: 'associated', disposition: 'pending', reason: reasonFor('association removal failed', e, needles) });
      }
    } else {
      const d = await a.removeCaseFromSuite(g.planId, g.suiteId, g.ids, { execute: false });
      const u = String(d && d.url).toLowerCase();
      if (!d || d.method !== 'DELETE' || !u.includes('/_apis/testplan/plans/') || !u.includes('/testcase?') || u.includes('destroy') || u.includes('/wit/workitems')) {
        throw new Error(`composed suite-entry removal descriptor for suite ${g.suiteId} is not an association-only DELETE on the TestCase route — structurally forbidden`);
      }
    }
  }

  // Suites first, then plans, then everything else — ledger order within each band.
  const band = (e) => (e.type === 'Test Suite' ? 0 : e.type === 'Test Plan' ? 1 : 2);
  const created = ledger.entries.filter((e) => e.kind === 'created')
    .map((e, i) => [e, i]).sort((x, y) => band(x[0]) - band(y[0]) || x[1] - y[1]).map(([e]) => e);
  let artifactDeleteAttempted = false;
  for (const entry of created) {
    if (['deleted', 'undeletable-standard', 'kept-pool'].includes(entry.disposition)) continue;
    // Disposition updates are keyed by id when the entry has one — duplicate
    // step names with distinct ids each get their own disposition; step is
    // the fallback only for id-less entries (sentinel descriptor-only rows).
    const addr = { ...(has(entry.id) ? { id: entry.id } : { step: entry.step }), kind: 'created' };
    if (entry.type === 'Test Case') {
      gl.setDisposition(ledgerFile, { ...addr, disposition: 'undeletable-standard', reason: TEST_CASE_REASON });
      continue;
    }
    if (entry.type === 'Test Run') {
      gl.setDisposition(ledgerFile, { ...addr, disposition: 'undeletable-standard', reason: RUN_REASON });
      continue;
    }
    if (entry.type === 'Test Suite' || entry.type === 'Test Plan') {
      const isSuite = entry.type === 'Test Suite';
      const own = pool && pool.suite && has(entry.id)
        && Number(entry.id) === Number(isSuite ? pool.suite.suiteId : pool.suite.planId);
      if (own) {
        // R3: the pool's own plan/suite is never deleted unless its row is kept-pool (skipped above).
        gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'pending', reason: `refused: this is the pool's own ${entry.type} (id ${entry.id}) and its row is not kept-pool — no delete request was made` });
        continue;
      }
      if (mode === 'live') {
        if (entry.status !== 'done' || !has(entry.id)) continue; // nothing reached the board
        if (isSuite && !has(entry.planId)) {
          gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'pending', reason: 'no planId recorded on this Test Suite row — the delete cannot be addressed' });
          continue;
        }
        artifactDeleteAttempted = true;
        try {
          if (isSuite) await a.deleteTestSuite(entry.planId, entry.id, { execute: true });
          else await a.deleteTestPlan(entry.id, { execute: true });
          gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'deleted' });
        } catch (e) {
          if (e && e.reason === 'not-services') {
            gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'undeletable-standard', reason: SERVER_REASON });
          } else {
            gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'pending', reason: reasonFor('delete failed', e, needles) });
          }
        }
      } else if (has(entry.id) && (!isSuite || has(entry.planId))) {
        // Sentinel: compose the testplan-route DELETE, assert it, send nothing.
        const d = isSuite ? await a.deleteTestSuite(entry.planId, entry.id, { execute: false }) : await a.deleteTestPlan(entry.id, { execute: false });
        const u = String(d && d.url).toLowerCase();
        if (!d || d.method !== 'DELETE' || !u.includes('/_apis/testplan/') || u.includes('destroy') || u.includes('/wit/workitems')) {
          throw new Error(`composed ${entry.type} delete descriptor for id ${entry.id} is not a testplan-route DELETE — structurally forbidden`);
        }
      }
      continue;
    }
    if (mode === 'live') {
      if (entry.status === 'done' && has(entry.id)) {
        try {
          await a.deleteWorkItem(entry.id, { execute: true });
          gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'deleted' });
        } catch (e) {
          gl.setDisposition(ledgerFile, { id: entry.id, kind: 'created', disposition: 'pending', reason: reasonFor('delete failed', e, needles) });
        }
      }
      // status 'failed' with no id: nothing reached the board — terminal per the check.
    } else if (has(entry.id)) {
      // Sentinel: prove the delete request composes, send nothing.
      const d = await a.deleteWorkItem(entry.id, { execute: false });
      if (String(d.url).toLowerCase().includes('destroy')) {
        throw new Error(`composed delete URL for id ${entry.id} contains a destroy parameter — structurally forbidden`);
      }
    }
  }

  // Pool safety: a deleted suite/plan must not have taken a pool Test Case with it.
  let poolCheck = { ran: false };
  if (artifactDeleteAttempted && pool && Array.isArray(pool.testCaseIds)) {
    const missing = [];
    for (const id of pool.testCaseIds) {
      try {
        const w = await a.getWorkItem(id);
        if (!w || w.id === undefined || w.id === null) missing.push(Number(id));
      } catch { missing.push(Number(id)); }
    }
    poolCheck = { ran: true, ok: missing.length === 0, missing };
  }

  const check = gl.checkLedger(ledgerFile, { pool });
  const { dest } = gl.finalizeLedger(ledgerFile, { runsDir });
  let scan;
  try {
    scan = scanSecrets({ targets: [dest], envFromDir });
  } catch (e) {
    scan = { ok: false, scannedFiles: 0, hits: [], error: e.message };
  }

  const exitCode = (!scan.ok || (poolCheck.ran && !poolCheck.ok)) ? 1 : check.exitCode;
  let projectRemoved = false;
  if (exitCode !== 1) {
    fs.rmSync(dir, { recursive: true, force: true });
    projectRemoved = true;
  }
  return {
    ok: exitCode !== 1,
    exitCode,
    mode,
    check,
    poolCheck,
    survivingDir: dest,
    scan: { ok: scan.ok, scannedFiles: scan.scannedFiles, hits: scan.hits, ...(scan.error ? { error: scan.error } : {}) },
    projectRemoved,
  };
}

// ── CLI ─────────────────────────────────────────────────────────────────────
if (require.main === module) {
  (async () => {
    try {
      const argv = process.argv.slice(2);
      const dir = argv[0] && !argv[0].startsWith('--') ? argv.shift() : null;
      const flags = {};
      for (let i = 0; i < argv.length; i += 2) {
        if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw usageError(`bad flag pair near ${argv[i]}`);
        flags[argv[i].slice(2)] = argv[i + 1];
      }
      const result = await runTeardown({ dir, runsDir: flags['runs-dir'], envFromDir: flags['env-from'], poolFile: flags.pool });
      console.log(JSON.stringify(result));
      process.exitCode = result.exitCode;
    } catch (e) {
      console.error(JSON.stringify({ ok: false, error: e.message }));
      process.exitCode = e.exitCode || 1;
    }
  })();
}

module.exports = { runTeardown };
