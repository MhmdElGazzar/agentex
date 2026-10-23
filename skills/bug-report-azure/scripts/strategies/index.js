'use strict';
// strategies/index.js — the bug-filing strategy registry: ONE static map from tracker
// provider (adapter.name) to its BugFilingStrategy, fail-closed.
//
// Adding a tracker = (a) its adapter under scripts/lib/tracker/adapters/, (b) its strategy
// module here, (c) ONE line in defaultRegistry below — plus its conformance fixture
// (conformance/<provider>.fixture.js; conformance.test.js fails for a registered strategy
// without one). No edit to the bug-report.js spine, none to the SKILL.md methodology.
//
// ── The BugFilingStrategy contract (every member REQUIRED — REQUIRED_MEMBERS) ──────────────
// Identity and wording
//   provider                              === adapter.name, the registry key
//   kinds                                 { plan, review, planName }: the plan and review artifact
//                                         kinds (so a plan never crosses trackers) and the name a
//                                         refusal uses for a file that is not this tracker's plan
//   parentLabel                           what the parent reference is called in a refusal
//                                         ("User Story id", "story key")
//   sanitize(text, fallback)              agent-safe text: routes, field references and operation
//                                         names never reach the agent
//   failureMessage(error)                 an agent-safe message for a thrown tracker error
//   operationName(op)                     an agent-safe name for a tracker operation
//   resultMessage(out)                    an agent-safe message for a failed operation's output
//   agentUrl(url)                         the url, or null when it is a REST route
//   fieldName(ref)                        a tracker field reference -> its display name
// References
//   parseParentRef(value)                 a parent reference -> its canonical form | null
//   sameRef(a, b)                         two references name the same item (the watchlist's
//                                         `sameStory`)
// Reads — ZERO writes, in this order (the spine's loadRuntime)
//   readFields(adapter, cwd, { refresh }) -> { cacheInfo, fieldMap, blocked[] }
//   readTemplate(adapter)                 -> { template, templateFields, blocked[] }
//   readParent(adapter, ref)              -> { parent, parentRaw, blocked[] }
//   beforeDiscovery(adapter)              rejects when the duplicate check cannot be trusted
//                                         (the spine blocks it as dup-check-failed); ADO: no-op
//   parentCandidates(adapter, parentRaw)  -> candidates[]; REJECTS on any hole
//   projectCandidates(cwd, adapter, { refresh, excludeIds }) -> candidates[]; REJECTS on failure
//                                         (an `agentHint` string on the error is appended to the
//                                         agent-facing block)
//   duplicateCandidates(adapter, ids)     the exact-title matches as candidates
// Shapes the agent sees
//   publicContext(runtime)                the `context` output (minus the duplicate review)
//   intentScaffold(runtime)               the intent template `--emit-intent` returns
//   normalizeIntent(intent, runtime)      -> { blocked, bugSpec, evidence, testCase, flags,
//                                         classificationReason }
//   sanitizeBlock(block)                  one validation block, agent-safe
//   semanticBugPlan(plan, bugSpec) / semanticBugLedger(ledger, bugSpec)   -> semantic steps
//   approvalBug(normalized, runtime, bugOut)   the `approval.bug` object
//   approvalExtra(bugOut)                 OPTIONAL: extra top-level keys for the approval
// Test cases
//   testCase.screen(intent)               request-free refusal of an intent before anything is
//                                         read: null | blocked[]
//   testCase.blockedOptions(normalized, opts)   fills live options into a blocked normalization
//   testCase.prepare({ normalized, runtime, opts, args, context, reviewReceipt })
//                                         -> { stop: { code, out } } | { summary, plan }
//   testCase.preflight({ artifact, opts })      -> null | { code, out }, before any write
//   testCase.execute({ artifact, bugResult, bugLedger, opts })
//                                         -> null (no test-case action) | { code, out }
//
// Bug
//   createBug(args, { cwd, fetch, spec, adapter })  the Bug's dry run (no --execute: validation and the plan,
//                                         zero writes) and its fixed write sequence (--execute:
//                                         { code, out } with an exact per-write ledger). ADO and
//                                         Jira both call create-bug.js's run(), unchanged (B2).
//
// get(name) fails closed (exit 2, before any adapter call) for an unregistered provider, a
// strategy missing a required member, or a provider/key mismatch — never a fallback to another
// provider's behavior (invariant 10).

const REQUIRED_MEMBERS = [
  'provider', 'kinds', 'parentLabel',
  'sanitize', 'failureMessage', 'operationName', 'resultMessage', 'agentUrl', 'fieldName',
  'parseParentRef', 'sameRef',
  'readFields', 'readTemplate', 'readParent', 'beforeDiscovery', 'createBug',
  'parentCandidates', 'projectCandidates', 'duplicateCandidates',
  'publicContext', 'intentScaffold', 'normalizeIntent', 'sanitizeBlock',
  'semanticBugPlan', 'semanticBugLedger', 'approvalBug',
  'testCase',
];
// The shared registry checks `provider` (a string) and every other listed member (a function).
// kinds, parentLabel and testCase are not functions; this module checks their shape itself.
const NON_FUNCTION_MEMBERS = ['kinds', 'parentLabel', 'testCase'];
const TEST_CASE_MEMBERS = ['screen', 'blockedOptions', 'prepare', 'preflight', 'execute'];

const path = require('node:path');
const generic = require(path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker', 'registry.js'));

function refusal(message) {
  const e = new Error(message);
  e.exitCode = 2;
  return e;
}

function shapeProblems(strategy) {
  const bad = [];
  const k = strategy.kinds;
  if (!k || typeof k !== 'object' || ['plan', 'review', 'planName'].some((key) => typeof k[key] !== 'string' || !k[key])) bad.push('kinds');
  if (typeof strategy.parentLabel !== 'string' || !strategy.parentLabel) bad.push('parentLabel');
  const t = strategy.testCase;
  const missing = !t || typeof t !== 'object' ? TEST_CASE_MEMBERS : TEST_CASE_MEMBERS.filter((m) => typeof t[m] !== 'function');
  for (const m of missing) bad.push(`testCase.${m}`);
  return bad;
}

function createRegistry(map) {
  const inner = generic.createRegistry({
    label: 'bug-filing strategy',
    requiredMembers: REQUIRED_MEMBERS.filter((m) => !NON_FUNCTION_MEMBERS.includes(m)),
    map,
  });
  return {
    providers: inner.providers,
    get(name) {
      const strategy = inner.get(name);
      const bad = shapeProblems(strategy);
      if (bad.length) {
        throw refusal(
          `The bug-filing strategy registered for tracker provider '${name}' is missing required member(s): ` +
          `${bad.join(', ')}. Refusing rather than falling back to another provider's behavior; nothing was read or written.`);
      }
      return strategy;
    },
  };
}

const ado = require('./ado.js');
const jira = require('./jira.js');

// One line per provider.
const defaultRegistry = createRegistry({
  ado,
  jira,
});

module.exports = { REQUIRED_MEMBERS, createRegistry, makeRegistry: createRegistry, defaultRegistry };
