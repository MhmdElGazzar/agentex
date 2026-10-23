'use strict';
// Release-gate teardown ledger — the gate's audit trail of everything it created
// on the tracker and what happened to it (design: release-e2e-gate, decision 4).
//
// Format (JSON, WritePlan-compatible entry shape plus kind/type/disposition):
//   { run: "<ISO timestamp>", mode: "live"|"sentinel", entries: [
//       { step, describe, kind: "created", type, id?, status, disposition, reason? } ] }
//
// status: 'done' | 'failed' | 'not-attempted' (WritePlan) plus 'descriptor-only'
// for sentinel-mode writes that stopped at the execute:false descriptor — chosen
// over "done + not-attempted" so an entry is self-describing: nothing with
// status 'descriptor-only' ever existed on the board, so no deletion is owed.
// disposition: 'deleted' | 'undeletable-standard' | 'removed' | 'pending' | 'not-attempted'
// | 'reused-pool' | 'kept-pool'.
//
// kind: 'created' — a work item the gate created (owed a delete);
//       'associated' — a suite entry the gate added to an EXISTING test case
//         (the suite-membership check, skill-consolidation-foundation R9):
//         { type: 'suite-entry', id: <test case>, planId, suiteId }, recorded
//         BEFORE the add request (write-ahead) and owed an association removal
//         — never a work-item delete. Terminal only when 'removed' (or
//         descriptor-only + not-attempted in sentinel mode).
//
//       'reused' — a pool Test Case the gate used but did not create (default
//         disposition 'reused-pool'): terminal only when its id is in the pool
//         file's testCaseIds; nothing is owed and nothing is ever sent for it.
//       'kept-pool' (a disposition, valid only on created Test Plan / Test Suite
//         rows) — the bootstrap plan/suite the pool is bound to: terminal only
//         when the id equals pool.suite.planId / pool.suite.suiteId. Both are
//         verified against the pool file and FAIL CLOSED: no pool, or a mismatch,
//         is non-terminal.
//
// TERMINAL-DISPOSITION RULE (decision 4): every kind:'created' entry must end
// 'deleted' or 'undeletable-standard' — except entries that never put anything
// on the board ('descriptor-only', or 'failed' with no id), whose
// 'not-attempted' is terminal. 'undeletable-standard' is always surfaced as a
// waivable finding (exit 3), never silent. Anything else non-terminal = FAIL.
//
// NEVER-NAME RULE: every stored entry is stripped of url fields, however deep —
// ADO URLs embed the org name — and every stored string has its http(s)://…
// substrings replaced by <url> (an error message carries a "(<url>)" tail).
// IDs and work-item types only.
//
// Exit codes (check): 0 all terminal, none undeletable · 3 terminal but
// undeletable-standard present (waivable) · 1 any non-terminal (FAIL) · 2 usage.
const fs = require('node:fs');
const path = require('node:path');

const KINDS = ['created', 'associated', 'reused'];
const DISPOSITIONS = ['deleted', 'undeletable-standard', 'removed', 'pending', 'not-attempted', 'reused-pool', 'kept-pool'];
const POOL_PLAN_TYPES = ['Test Plan', 'Test Suite'];

// Replace every http(s)://… substring (up to whitespace, a quote, an angle bracket or ')').
function scrubUrls(text) {
  return String(text).replace(/https?:\/\/[^\s"'<>)]+/gi, '<url>');
}

// A ledger-safe failure text: URLs go FIRST (so a partly redacted URL can never survive as a
// fragment), then every env needle value (longest first), then any email address and any
// 40+ character token-shaped run (a PAT-like string; ids are short digits, so no id is touched).
function redactReason(text, needleValues = []) {
  let out = scrubUrls(text);
  for (const v of [...needleValues].filter(Boolean).sort((a, b) => b.length - a.length)) out = out.split(v).join('<redacted>');
  return out
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, '<token>');
}

// reused-pool belongs only to kind reused; kept-pool only to created Test Plan / Test Suite.
function assertCombination(kind, type, disposition) {
  if (disposition === 'reused-pool' && kind !== 'reused') {
    throw usageError('disposition reused-pool is valid only on a kind reused entry');
  }
  if (disposition === 'kept-pool' && !(kind === 'created' && POOL_PLAN_TYPES.includes(type))) {
    throw usageError('disposition kept-pool is valid only on a created Test Plan or Test Suite entry');
  }
}

// Deep-strip every field named url (any casing) — never-name rule — and scrub
// URLs out of every stored string.
function sanitizeEntry(value) {
  if (typeof value === 'string') return scrubUrls(value);
  if (Array.isArray(value)) return value.map(sanitizeEntry);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.toLowerCase() === 'url') continue;
      out[k] = sanitizeEntry(v);
    }
    return out;
  }
  return value;
}

function readLedger(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeLedger(file, ledger) {
  fs.writeFileSync(file, JSON.stringify(ledger, null, 2) + '\n');
}

function openLedger(file, mode) {
  if (mode !== 'live' && mode !== 'sentinel') throw usageError(`mode must be live or sentinel (got ${JSON.stringify(mode)})`);
  if (fs.existsSync(file)) throw usageError(`ledger already exists at ${file} — refusing to overwrite an audit trail`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ledger = { run: new Date().toISOString(), mode, entries: [] };
  writeLedger(file, ledger);
  return ledger;
}

// Append one entry. Defaults follow the ledger's mode: live → status 'done' +
// disposition 'pending' (a deletion is owed); sentinel → 'descriptor-only' +
// 'not-attempted' (nothing reached the board).
function recordEntry(file, entry) {
  const ledger = readLedger(file);
  if (!entry || typeof entry.step !== 'string' || typeof entry.describe !== 'string') {
    throw usageError('an entry needs at least {step, describe}');
  }
  const sentinel = ledger.mode === 'sentinel';
  const kind = entry.kind === undefined ? 'created' : entry.kind;
  if (!KINDS.includes(kind)) throw usageError(`kind must be one of ${KINDS.join('|')}`);
  const defaultDisposition = kind === 'reused' ? 'reused-pool' : (sentinel ? 'not-attempted' : 'pending');
  const e = sanitizeEntry({
    status: sentinel ? 'descriptor-only' : 'done',
    ...entry,
    kind,
    disposition: entry.disposition === undefined ? defaultDisposition : entry.disposition,
  });
  if (!DISPOSITIONS.includes(e.disposition)) throw usageError(`disposition must be one of ${DISPOSITIONS.join('|')}`);
  assertCombination(e.kind, e.type, e.disposition);
  if (e.id !== undefined && e.id !== null && String(e.id).trim() !== '' && !Number.isNaN(Number(e.id))) e.id = Number(e.id);
  // Stable field order for human diffing of surviving ledgers.
  const ordered = { step: e.step, describe: e.describe, kind: e.kind };
  for (const k of ['type', 'id', 'status', 'disposition', 'reason']) if (e[k] !== undefined) ordered[k] = e[k];
  for (const k of Object.keys(e)) if (!(k in ordered)) ordered[k] = e[k];
  ledger.entries.push(ordered);
  writeLedger(file, ledger);
  return ordered;
}

// Set the (usually terminal) disposition of one entry. An entry that carries
// an id MUST be addressed by that id — duplicate step names with distinct ids
// (several Test Cases from one /design-test) each get their own disposition.
// step is the fallback ONLY for id-less entries (e.g. sentinel descriptor-only
// rows), so step addressing can never silently land on the wrong board item.
// The optional kind filter separates rows that share an id: a pooled test case
// can be both a reused row and a suite entry ('associated').
function setDisposition(file, { id, step, disposition, reason, kind }) {
  if (!DISPOSITIONS.includes(disposition)) throw usageError(`disposition must be one of ${DISPOSITIONS.join('|')}`);
  const ledger = readLedger(file);
  const byId = id !== undefined && id !== null;
  const kindOk = (e) => kind === undefined || e.kind === kind;
  const entry = byId
    ? ledger.entries.find((e) => e.id === Number(id) && kindOk(e))
    : ledger.entries.find((e) => (e.id === undefined || e.id === null) && e.step === step && kindOk(e));
  if (!entry) throw usageError(`no ledger entry matches ${byId ? `id ${id}` : `id-less step ${step}`}${kind !== undefined ? ` of kind ${kind}` : ''}`);
  assertCombination(entry.kind, entry.type, disposition);
  entry.disposition = disposition;
  if (reason !== undefined) entry.reason = scrubUrls(reason);
  writeLedger(file, ledger);
  return entry;
}

// Is this created/associated entry allowed to rest where it is? (terminal-disposition rule)
function isTerminal(entry, pool) {
  if (entry.kind === 'reused') {
    return entry.disposition === 'reused-pool' && Boolean(pool) && Array.isArray(pool.testCaseIds)
      && pool.testCaseIds.map(Number).includes(Number(entry.id));
  }
  if (entry.kind === 'created' && entry.disposition === 'kept-pool') {
    const s = pool && pool.suite;
    if (!s || entry.id === undefined || entry.id === null) return false;
    if (entry.type === 'Test Plan') return s.planId !== undefined && Number(s.planId) === Number(entry.id);
    if (entry.type === 'Test Suite') return s.suiteId !== undefined && Number(s.suiteId) === Number(entry.id);
    return false;
  }
  if (entry.kind === 'associated') {
    if (entry.disposition === 'removed') return true;
    return entry.status === 'descriptor-only' && entry.disposition === 'not-attempted';
  }
  if (entry.disposition === 'deleted' || entry.disposition === 'undeletable-standard') return true;
  // Nothing ever reached the board — no deletion owed:
  if (entry.status === 'descriptor-only' && entry.disposition === 'not-attempted') return true;
  if (entry.status === 'failed' && (entry.id === undefined || entry.id === null)) return true;
  return false;
}

function checkLedger(ledgerOrFile, { pool } = {}) {
  const ledger = typeof ledgerOrFile === 'string' ? readLedger(ledgerOrFile) : ledgerOrFile;
  const created = ledger.entries.filter((e) => e.kind === 'created');
  const associated = ledger.entries.filter((e) => e.kind === 'associated');
  const reused = ledger.entries.filter((e) => e.kind === 'reused');
  const nonTerminal = [...created, ...associated, ...reused].filter((e) => !isTerminal(e, pool))
    .map((e) => ({ step: e.step, kind: e.kind, type: e.type, id: e.id, status: e.status, disposition: e.disposition }));
  const undeletableStandard = created.filter((e) => e.disposition === 'undeletable-standard')
    .map((e) => ({ step: e.step, type: e.type, id: e.id }));
  const exitCode = nonTerminal.length ? 1 : (undeletableStandard.length ? 3 : 0);
  return {
    ok: exitCode !== 1,
    exitCode,
    mode: ledger.mode,
    created: created.length,
    deleted: created.filter((e) => e.disposition === 'deleted').length,
    associations: associated.length,
    associationsRemoved: associated.filter((e) => e.disposition === 'removed').length,
    reused: reused.length,
    keptPool: created.filter((e) => e.disposition === 'kept-pool').length,
    undeletableStandard,
    nonTerminal,
  };
}

// The surviving home for run artifacts — under the PLUGIN REPO root (resolved
// at runtime from this file's location: scripts/release-gate/ → repo root),
// in the untracked .claude/ dev area. Never committed.
function defaultRunsDir() {
  return path.join(path.resolve(__dirname, '..', '..'), '.claude', 'release-gate', 'runs');
}

// Copy the ledger's whole directory (ledger.json + gate log + any evidence the
// persona parked beside it) to <runsDir>/<ts>/ BEFORE the throwaway project is
// deleted — the owner's confirmation gate reads the ledger from there.
function finalizeLedger(file, { runsDir } = {}) {
  const ledger = readLedger(file); // validates the file parses
  const ts = String(ledger.run).replace(/:/g, '-'); // Windows-safe dir name
  const dest = path.join(runsDir || defaultRunsDir(), ts);
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(path.dirname(file), dest, { recursive: true });
  return { dest, copied: fs.readdirSync(dest) };
}

function usageError(message) {
  const e = new Error(message);
  e.exitCode = 2;
  return e;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
// node gate-ledger.js open <ledger> --mode live|sentinel
// node gate-ledger.js record <ledger> --step s --describe d [--type t] [--id n] [--status s] [--disposition d] [--reason r]
// node gate-ledger.js disposition <ledger> (--id n | --step s) [--kind k] --disposition d [--reason r]
// node gate-ledger.js check <ledger> [--pool pool.json]
// node gate-ledger.js finalize <ledger> [--runs-dir dir]
function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw usageError(`bad flag pair near ${argv[i]}`);
    flags[argv[i].slice(2)] = argv[i + 1];
  }
  return flags;
}

function main(argv) {
  const [cmd, file, ...rest] = argv;
  if (!cmd || !file) throw usageError('usage: gate-ledger.js <open|record|disposition|check|finalize> <ledger-path> [flags]');
  const flags = parseFlags(rest);
  switch (cmd) {
    case 'open':
      return { ok: true, opened: file, mode: openLedger(file, flags.mode).mode };
    case 'record':
      return { ok: true, recorded: recordEntry(file, flags) };
    case 'disposition':
      return { ok: true, entry: setDisposition(file, flags) };
    case 'check': {
      let pool;
      if (flags.pool !== undefined) {
        try { pool = JSON.parse(fs.readFileSync(flags.pool, 'utf8')); } catch (e) { throw usageError(`cannot read the pool file: ${e.message}`); }
      }
      return checkLedger(file, { pool });
    }
    case 'finalize':
      return { ok: true, ...finalizeLedger(file, { runsDir: flags['runs-dir'] }) };
    default:
      throw usageError(`unknown command "${cmd}"`);
  }
}

if (require.main === module) {
  try {
    const result = main(process.argv.slice(2));
    console.log(JSON.stringify(result));
    process.exitCode = typeof result.exitCode === 'number' ? result.exitCode : 0;
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message }));
    process.exitCode = e.exitCode || 1;
  }
}

module.exports = {
  openLedger, readLedger, recordEntry, setDisposition, checkLedger, finalizeLedger,
  defaultRunsDir, sanitizeEntry, scrubUrls, redactReason,
};
