#!/usr/bin/env node
// bug-report.js — the agent-facing boundary for one bug filing, on any registered tracker.
//
// The caller supplies semantic intent. This script is the spine: the CLI, the intent I/O, the
// ranked duplicate review and its receipt, the integrity-checked plan artifact, single-use
// execution, evidence proofs and the CI refusal. Everything that knows a tracker — field
// references, parent and link semantics, candidate discovery, the write sequence's wording, test
// cases — lives behind the bug-filing strategy registry (strategies/index.js): `run` resolves the
// adapter, then `registry.get(adapter.name)` before any request, and refuses (exit 2) a provider
// with an adapter but no strategy. Bug mechanics are create-bug.js's. REST routes, patch
// documents, field references, auth and run plumbing never reach the agent.
//
// Commands:
//   context [--parent <story-ref>] [--emit-intent] [--intent <intent.json>] [--duplicate-view all] [--refresh-fields] [--refresh-bugs]
//   prepare --intent <intent.json> --duplicate-review <review-id> --plan <plan.json> [--refresh-fields] [--refresh-bugs]
//   execute --plan <plan.json>
//
// `prepare` performs reads and validation only, then writes a local integrity-
// checked plan artifact. `execute` accepts only that artifact. User approval is
// still a conversation policy, but the artifact makes the approved plan and
// executed inputs the same data instead of relying on the model to reconstruct
// flags, fields, routes, or a new bug id.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TRACKER_LIB = path.join(__dirname, '..', '..', '..', 'scripts', 'lib', 'tracker');
const { resolveTracker, TrackerError } = require(path.join(TRACKER_LIB, 'index.js'));
const { checkFiles } = require('./check-image.js');
const qaRecords = require(path.join(__dirname, '..', '..', '..', 'scripts', 'qa-records.js'));
const {
  rankDuplicateCandidates,
  projectShortlist,
  rankingIntentSnapshot,
  RANKING_FIELDS,
  RANKING_STRATEGY,
  DEFAULT_SHORTLIST_SIZE,
} = require('./duplicate-ranking.js');
const {
  RAW_INTENT_CONTRACT, nonEmpty, positiveId, missing, semanticCreated, notAttempted,
} = require('./intent-contract.js');
const { defaultRegistry } = require('./strategies/index.js');
const defaultStrategy = require('./strategies/ado.js');

const ARTIFACT_VERSION = 1;
const DUPLICATE_REVIEW_VERSION = 1;
const WATCHLIST_MATCH_LIMIT = 10;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const eq = arg.indexOf('=');
    if (eq !== -1) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[arg.slice(2)] = true;
      else { out[arg.slice(2)] = next; i++; }
    }
  }
  return out;
}

// A tracker-neutral wording used only when an error is raised before a strategy is resolved
// (adapter creation); every later error is worded by its own strategy.
const NEUTRAL_WORDING = {
  failureMessage: (error) => (error && error.message) || 'operation failed',
  operationName: (op) => String(op || 'tracker operation'),
};

function duplicateReviewInputBlocks(intent, strategy) {
  const blocked = [];
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) {
    return [{ reason: 'invalid-input', message: 'intent must be a JSON object' }];
  }
  for (const field of RANKING_FIELDS) {
    if (field === RAW_INTENT_CONTRACT.fields.steps) {
      if (!Array.isArray(intent[field]) || intent[field].length === 0 || intent[field].some((step) => !nonEmpty(step))) {
        missing(blocked, field, `${field} must be a non-empty array of meaningful reproduction steps`);
      }
    } else if (!nonEmpty(intent[field])) {
      missing(blocked, field, `${field} is required before duplicate review`);
    }
  }
  if (!strategy.parseParentRef(intent[RAW_INTENT_CONTRACT.fields.parentStoryId])) {
    missing(blocked, RAW_INTENT_CONTRACT.fields.parentStoryId, `a valid parent ${strategy.parentLabel} is required before duplicate review`);
  }
  return blocked;
}

function canonicalDuplicateCandidate(candidate) {
  return {
    id: positiveId(candidate && candidate.id) || (candidate && candidate.id) || null,
    type: candidate && candidate.type || null,
    title: candidate && candidate.title || null,
    state: candidate && candidate.state || null,
    url: candidate && candidate.url || null,
    reproductionSummary: candidate && candidate.reproductionSummary || null,
    detailsUnavailable: candidate && candidate.detailsUnavailable || null,
    source: candidate && candidate.source || null,
    parentId: candidate && candidate.parentId || null,
  };
}

function compareCandidateIds(left, right) {
  const leftId = positiveId(left && left.id);
  const rightId = positiveId(right && right.id);
  if (leftId && rightId && leftId !== rightId) return leftId - rightId;
  const leftText = String(left && left.id || '');
  const rightText = String(right && right.id || '');
  return leftText === rightText ? 0 : (leftText < rightText ? -1 : 1);
}

function duplicateReviewDigest(runtime, intent, shortlistCandidateIds) {
  // Every parent-scoped candidate binds the receipt. A project-wide candidate binds it
  // only while shortlisted, so an edit to an unrelated Bug elsewhere in the project does
  // not make the review stale; one that moves into the shortlist does.
  const shortlisted = new Set(shortlistCandidateIds);
  const candidates = (runtime.duplicateCandidates || [])
    .filter((candidate) => candidate.source !== 'project' || shortlisted.has(candidate.id))
    .map(canonicalDuplicateCandidate)
    .sort(compareCandidateIds);
  return artifactDigest({
    kind: runtime.strategy.kinds.review,
    schemaVersion: DUPLICATE_REVIEW_VERSION,
    trackerKey: trackerKey(runtime.adapter),
    parent: runtime.parent ? {
      id: runtime.parent.id,
      type: runtime.parent.type,
      title: runtime.parent.title,
      state: runtime.parent.state,
    } : null,
    rankingVersion: RANKING_STRATEGY,
    rankingIntent: rankingIntentSnapshot(intent),
    candidates,
    shortlistCandidateIds,
  });
}

function buildDuplicateReview(runtime, intent, { view = 'shortlist' } = {}) {
  const ranking = rankDuplicateCandidates(intent, runtime.duplicateCandidates || []);
  const shortlist = projectShortlist(ranking, DEFAULT_SHORTLIST_SIZE);
  const shortlistCandidateIds = shortlist.candidates.map((candidate) => candidate.id);
  const allCandidates = ranking.ranked.map((entry) => ({ ...entry.candidate }));
  const selected = view === 'all' ? allCandidates : shortlist.candidates;
  const reviewId = duplicateReviewDigest(runtime, intent, shortlistCandidateIds);
  return {
    duplicateCandidates: selected,
    duplicateReview: {
      reviewId,
      strategy: RANKING_STRATEGY,
      view,
      defaultShortlistSize: DEFAULT_SHORTLIST_SIZE,
      totalCandidates: allCandidates.length,
      shownCandidates: selected.length,
      omittedCandidateCount: Math.max(0, allCandidates.length - selected.length),
      truncated: selected.length < allCandidates.length,
      pinnedExactTitleCount: shortlist.pinnedExactTitleCount,
      shortlistCandidateIds,
      lowSignal: Boolean(ranking.diagnostics && ranking.diagnostics.lowSignal),
      ...projectWideCount(runtime),
    },
  };
}

function projectWideCount(runtime) {
  const n = (runtime.duplicateCandidates || []).filter((candidate) => candidate.source === 'project').length;
  return n ? { projectWideCandidates: n } : {};
}

function pendingDuplicateReview(runtime) {
  const totalCandidates = (runtime.duplicateCandidates || []).length;
  return {
    status: 'intent-required',
    strategy: RANKING_STRATEGY,
    view: 'shortlist',
    defaultShortlistSize: DEFAULT_SHORTLIST_SIZE,
    totalCandidates,
    shownCandidates: 0,
    omittedCandidateCount: totalCandidates,
    truncated: totalCandidates > 0,
    pinnedExactTitleCount: 0,
    shortlistCandidateIds: [],
  };
}

function compactDuplicateReview(review) {
  return {
    reviewId: review.reviewId,
    strategy: review.strategy,
    defaultShortlistSize: review.defaultShortlistSize,
    totalCandidates: review.totalCandidates,
    pinnedExactTitleCount: review.pinnedExactTitleCount,
    shortlistCandidateIds: [...review.shortlistCandidateIds],
  };
}

// The reads behind one `context` / `prepare`: the strategy's field metadata, template and parent,
// then the duplicate candidates (parent-scoped, then the project-wide mirror) and the QA watchlist.
// Every duplicate-check failure blocks (fails closed): a filing is never made blind.
async function loadRuntime(cwd, adapter, strategy, { parentStoryId, refreshFields = false, refreshBugs = false } = {}) {
  const fields = await strategy.readFields(adapter, cwd, { refresh: refreshFields });
  const blocked = [...fields.blocked];

  const tpl = await strategy.readTemplate(adapter);
  blocked.push(...tpl.blocked);

  // One identity/credential check before the first discovery read; it is asked once, and a
  // failure stands in for every discovery read that would have followed.
  let discoveryChecked = false;
  let discoveryError = null;
  const discoveryTrusted = async () => {
    if (!discoveryChecked) {
      discoveryChecked = true;
      try { await strategy.beforeDiscovery(adapter); } catch (e) { discoveryError = e; }
    }
    return !discoveryError;
  };

  let parent = null;
  let parentRaw = null;
  let parentCandidates = [];
  if (parentStoryId !== undefined && parentStoryId !== null && parentStoryId !== '') {
    const read = await strategy.readParent(adapter, parentStoryId);
    parent = read.parent;
    parentRaw = read.parentRaw;
    blocked.push(...read.blocked);
    if (parent && !read.blocked.length) {
      if (await discoveryTrusted()) {
        try {
          parentCandidates = await strategy.parentCandidates(adapter, parentRaw);
        } catch (e) {
          blocked.push({
            reason: 'dup-check-failed',
            message: `parent-scoped duplicate check failed — refusing to file blind (fails closed): ${strategy.failureMessage(e)}`,
          });
        }
      } else {
        blocked.push({
          reason: 'dup-check-failed',
          message: `parent-scoped duplicate check failed — refusing to file blind (fails closed): ${strategy.failureMessage(discoveryError)}`,
        });
      }
    }
  }

  // Project-wide recall: Bugs under OTHER stories, from the local mirror brought up to
  // date by one delta read. A failed sync fails the duplicate check closed.
  let projectCandidates = [];
  if (await discoveryTrusted()) {
    try {
      projectCandidates = await strategy.projectCandidates(cwd, adapter, {
        refresh: refreshBugs,
        excludeIds: parentCandidates.map((candidate) => candidate.id),
      });
    } catch (e) {
      blocked.push({
        reason: 'dup-check-failed',
        message: `project-wide duplicate check failed — refusing to file blind (fails closed): ${strategy.failureMessage(e)}${(e && e.agentHint) || ''}`,
      });
    }
  } else if (!blocked.some((block) => block.reason === 'dup-check-failed')) {
    blocked.push({
      reason: 'dup-check-failed',
      message: `project-wide duplicate check failed — refusing to file blind (fails closed): ${strategy.failureMessage(discoveryError)}`,
    });
  }

  // The QA watchlist (scripts/qa-records.js): open items parked on someone outside QA.
  // Local and lazily created — no files is zero entries, not an error; a file that
  // exists but cannot be read blocks, so a parked item is never silently missed.
  let watchlist = [];
  try {
    watchlist = await openWatchlistEntries(cwd);
  } catch (e) {
    blocked.push({
      reason: 'watchlist-unreadable',
      message: `the QA watchlist could not be read — refusing to file blind (fails closed): ${strategy.failureMessage(e)}`,
    });
  }

  return {
    adapter, strategy, fields, cacheInfo: fields.cacheInfo, fieldMap: fields.fieldMap, blocked,
    template: tpl.template, templateFields: tpl.templateFields, parent, parentRaw,
    duplicateCandidates: [...parentCandidates, ...projectCandidates],
    watchlist,
  };
}

async function openWatchlistEntries(cwd) {
  const { code, out } = await qaRecords.run(['list', '--kind', 'all', '--status', 'open'], { cwd });
  if (code !== 0) throw new Error((out && out.error && out.error.message) || 'qa-records.js list failed');
  return (out && out.entries) || [];
}

// Open watchlist entries that may describe this same defect: ranked against the intent
// with the duplicate ranker, kept when they share at least two informative terms or are
// recorded against the selected parent story. Informational — never a verdict, never
// part of the review receipt.
function watchlistMatches(runtime, intent) {
  const entries = runtime.watchlist || [];
  if (!entries.length) return [];
  const sameStory = (entry) => Boolean(runtime.parent && runtime.strategy.sameRef(runtime.parent.id, entry.ref));
  const documents = entries.map((entry) => ({
    id: entry.id,
    title: String(entry.text || '').split('\n')[0],
    reproductionSummary: entry.text || '',
    entry,
  }));
  const { ranked } = rankDuplicateCandidates(intent, documents);
  return ranked
    .filter(({ candidate, match }) => match.uniqueMatchedTermCount >= 2 || sameStory(candidate.entry))
    .slice(0, WATCHLIST_MATCH_LIMIT)
    .map(({ candidate, match }) => ({
      id: candidate.entry.id,
      kind: candidate.entry.kind,
      file: candidate.entry.file,
      ref: candidate.entry.ref,
      createdAt: candidate.entry.createdAt,
      text: candidate.entry.text,
      sameStory: sameStory(candidate.entry),
      matchedTerms: [...new Set([...match.matchedTitleTerms, ...match.matchedReproductionTerms])].slice(0, 8),
    }));
}

function watchlistOutput(runtime, intent) {
  const matches = watchlistMatches(runtime, intent);
  return matches.length ? { watchlistMatches: matches } : {};
}

function bugArgs(flags, { execute = false, refreshFields = false } = {}) {
  return [
    ...(execute ? ['--execute'] : []),
    ...(flags.allowDuplicate ? ['--allow-duplicate'] : []),
    ...(flags.noScreenshots ? ['--no-screenshots'] : []),
    ...(flags.force ? ['--force'] : []),
    ...(refreshFields ? ['--refresh-fields'] : []),
  ];
}

function duplicateIds(out) {
  const ids = out && out.validation && out.validation.duplicates;
  return Array.isArray(ids) ? ids : [];
}

async function publicBlocked(strategy, out, adapter, context, evidence, review) {
  const ids = duplicateIds(out);
  const exactTitleCandidates = ids.length ? await strategy.duplicateCandidates(adapter, ids) : [];
  return {
    ok: false,
    mode: 'blocked',
    blocked: (out.blocked || [{ reason: 'operation-failed', message: strategy.resultMessage(out) }]).map(strategy.sanitizeBlock),
    ...(out.cacheStale ? { cacheStale: true } : {}),
    ...(out.validation && out.validation.parent ? { parent: out.validation.parent } : {}),
    ...(exactTitleCandidates.length ? { duplicateCandidates: exactTitleCandidates } : {}),
    ...(review ? { duplicateReview: compactDuplicateReview(review) } : {}),
    ...(evidence ? { evidence } : {}),
    ...(context ? { context } : {}),
    nothingWritten: true,
  };
}

function trackerKey(adapter) {
  return crypto.createHash('sha256')
    .update(`${adapter.name}\0${adapter.config.base}\0${adapter.config.project}`)
    .digest('hex');
}

function artifactDigest(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function attachmentProofs(files) {
  return (files || []).map((file) => {
    try {
      const bytes = fs.readFileSync(file);
      return {
        file,
        exists: true,
        bytes: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      };
    } catch {
      return { file, exists: false };
    }
  });
}

function verifyAttachmentProofs(proofs) {
  const current = attachmentProofs((proofs || []).map((proof) => proof.file));
  const changed = [];
  for (let i = 0; i < current.length; i++) {
    const expected = proofs[i];
    const actual = current[i];
    if (
      expected.exists !== actual.exists ||
      expected.bytes !== actual.bytes ||
      expected.sha256 !== actual.sha256
    ) changed.push(expected.file);
  }
  return changed;
}

function markPlanUsed(cwd, approvalId, now) {
  const file = path.join(cwd, '.agentex', 'cache', 'bug-plan-used', approvalId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, JSON.stringify({ approvalId, startedAt: now() }) + '\n', { encoding: 'utf8', flag: 'wx' });
    return null;
  } catch (e) {
    if (e.code === 'EEXIST') return 'this approved plan has already been executed or attempted; prepare and approve a new plan before another write';
    throw e;
  }
}

function readJson(file, label) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    const err = new Error(`could not read ${label} ${file}: ${e.message}`);
    err.exitCode = 2;
    throw err;
  }
}

function writePlanArtifact(file, artifact) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.writeFileSync(file, JSON.stringify(artifact, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' }); }
  catch (e) {
    const err = new Error(e.code === 'EEXIST'
      ? `plan file already exists: ${file}; use a new path so an approved plan is never overwritten`
      : `could not write plan file ${file}: ${e.message}`);
    err.exitCode = 2;
    throw err;
  }
}

async function prepare(argv, opts) {
  const { strategy, adapter } = opts;
  const args = parseArgs(argv);
  if (!args.intent || !args.plan) {
    return { code: 2, out: { ok: false, mode: 'blocked', error: { message: 'prepare requires --intent <intent.json> and --plan <plan.json>' }, nothingWritten: true } };
  }
  const intentFile = path.resolve(opts.cwd, args.intent);
  const planFile = path.resolve(opts.cwd, args.plan);
  const intent = readJson(intentFile, 'intent');
  // A request-free refusal (a capability the tracker lacks) comes before anything is read.
  const screened = strategy.testCase.screen(intent);
  if (screened && screened.length) {
    return { code: 2, out: { ok: false, mode: 'blocked', blocked: screened, nothingWritten: true } };
  }
  const parentStoryId = intent && intent[RAW_INTENT_CONTRACT.fields.parentStoryId];
  const runtime = await loadRuntime(opts.cwd, adapter, strategy, {
    parentStoryId,
    refreshFields: Boolean(args['refresh-fields']),
    refreshBugs: Boolean(args['refresh-bugs']),
  });
  const context = strategy.publicContext(runtime);
  if (runtime.blocked.length) {
    return { code: 2, out: { ok: false, mode: 'blocked', blocked: runtime.blocked, context, nothingWritten: true } };
  }

  const normalized = strategy.normalizeIntent(intent, runtime);
  if (normalized.blocked.length) {
    await strategy.testCase.blockedOptions(normalized, opts);
    return { code: 2, out: { ok: false, mode: 'blocked', blocked: normalized.blocked, context, nothingWritten: true } };
  }

  const currentReview = buildDuplicateReview(runtime, intent);
  const suppliedReviewId = args['duplicate-review'];
  if (!nonEmpty(suppliedReviewId) || String(suppliedReviewId) !== currentReview.duplicateReview.reviewId) {
    const missingReview = !nonEmpty(suppliedReviewId);
    return {
      code: 2,
      out: {
        ok: false,
        mode: 'blocked',
        blocked: [{
          reason: missingReview ? 'duplicate-review-required' : 'duplicate-review-stale',
          message: missingReview
            ? 'review the returned duplicate shortlist, then rerun prepare with its review id'
            : 'the duplicate review is stale because its parent, project, ranking input, or candidate snapshot changed; review the refreshed shortlist and rerun prepare with the new review id',
        }],
        context,
        ...currentReview,
        nothingWritten: true,
      },
    };
  }
  const reviewReceipt = compactDuplicateReview(currentReview.duplicateReview);

  const evidenceChecks = checkFiles(normalized.evidence.attach);
  const invalidEvidence = evidenceChecks.filter((check) => !check.ok);
  const unavailableEvidence = evidenceChecks.filter((check) =>
    !check.ok && check.issues.some((issue) => issue === 'not-found' || issue === 'unreadable'));
  if (unavailableEvidence.length) {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked',
        blocked: [{
          reason: 'evidence-unavailable',
          files: unavailableEvidence.map((check) => ({ file: check.file, issues: check.issues })),
          message: 'evidence selected for upload is missing or unreadable; it cannot be waived as structurally invalid',
        }],
        context,
        duplicateReview: reviewReceipt,
        evidence: { attach: evidenceChecks, reject: normalized.evidence.reject },
        nothingWritten: true,
      },
    };
  }
  if (invalidEvidence.length && !normalized.evidence.allowInvalid) {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked',
        blocked: [{
          reason: 'attachment-invalid',
          files: invalidEvidence.map((check) => ({ file: check.file, issues: check.issues })),
          message: 'evidence selected for upload failed structural validation; fix or reject it, or obtain an explicit invalid-evidence override',
        }],
        context,
        duplicateReview: reviewReceipt,
        evidence: { attach: evidenceChecks, reject: normalized.evidence.reject },
        nothingWritten: true,
      },
    };
  }
  const proofs = attachmentProofs(normalized.evidence.attach);
  const bugResult = await strategy.createBug(
    // loadRuntime already rebuilt Bug metadata when refresh was requested.
    bugArgs(normalized.flags),
    { cwd: opts.cwd, fetch: opts.fetch, spec: normalized.bugSpec, adapter },
  );
  if (bugResult.code !== 0) {
    return {
      code: bugResult.code,
      out: await publicBlocked(strategy, bugResult.out, adapter, context, {
        attach: evidenceChecks,
        reject: normalized.evidence.reject,
      }, currentReview.duplicateReview),
    };
  }

  const exactTitleCandidates = await strategy.duplicateCandidates(adapter, duplicateIds(bugResult.out));
  const test = await strategy.testCase.prepare({ normalized, runtime, opts, args, context, reviewReceipt });
  if (test.stop) return test.stop;

  const writePlan = [
    ...strategy.semanticBugPlan(bugResult.out.plan, normalized.bugSpec),
    ...test.plan,
  ];
  const approval = {
    bug: strategy.approvalBug(normalized, runtime, bugResult.out),
    evidence: {
      attach: evidenceChecks,
      reject: normalized.evidence.reject,
      screenshotWaiver: normalized.evidence.waiveScreenshots,
      invalidEvidenceOverride: normalized.evidence.allowInvalid,
    },
    duplicateReview: reviewReceipt,
    ...(exactTitleCandidates.length ? { exactTitleCandidates } : {}),
    ...watchlistOutput(runtime, intent),
    duplicateDecision: normalized.flags.allowDuplicate ? 'file despite returned candidates' : 'no exception requested',
    ...(typeof strategy.approvalExtra === 'function' ? strategy.approvalExtra(bugResult.out) : {}),
    testCase: test.summary,
    writePlan,
    nothingWritten: true,
  };
  const payload = {
    kind: strategy.kinds.plan,
    schemaVersion: ARTIFACT_VERSION,
    preparedAt: opts.now(),
    trackerKey: trackerKey(runtime.adapter),
    attachmentProofs: proofs,
    bugSpec: normalized.bugSpec,
    flags: normalized.flags,
    testCase: normalized.testCase,
    approval,
  };
  const approvalId = artifactDigest(payload);
  const artifact = { ...payload, approvalId };
  writePlanArtifact(planFile, artifact);
  return {
    code: 0,
    out: { ok: true, mode: 'plan', approvalId, planFile, approval },
  };
}

function validateArtifact(artifact, strategy = defaultStrategy) {
  if (!artifact || artifact.kind !== strategy.kinds.plan || artifact.schemaVersion !== ARTIFACT_VERSION) {
    return `not a supported AgenTeX ${strategy.kinds.planName}`;
  }
  const { approvalId, ...payload } = artifact;
  if (!approvalId || artifactDigest(payload) !== approvalId) return 'plan integrity check failed; prepare a new plan and approve that plan';
  return null;
}

async function execute(argv, opts) {
  const { strategy, adapter } = opts;
  const args = parseArgs(argv);
  if (!args.plan) {
    return { code: 2, out: { ok: false, mode: 'blocked', error: { message: 'execute requires --plan <approved-plan.json>' }, nothingWritten: true } };
  }
  const planFile = path.resolve(opts.cwd, args.plan);
  const artifact = readJson(planFile, 'plan');
  const invalid = validateArtifact(artifact, strategy);
  if (invalid) return { code: 2, out: { ok: false, mode: 'blocked', blocked: [{ reason: 'invalid-plan', message: invalid }], nothingWritten: true } };

  if (process.env.AGENTEX_CI === '1') {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked',
        blocked: [{ reason: 'ci-mode', message: 'tracker writes are disabled in CI; file this Bug from an interactive session' }],
        nothingWritten: true,
      },
    };
  }


  const changedAttachments = verifyAttachmentProofs(artifact.attachmentProofs || []);
  if (changedAttachments.length) {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked',
        blocked: [{ reason: 'evidence-changed', files: changedAttachments, message: 'approved evidence changed or disappeared; prepare and approve a new plan' }],
        nothingWritten: true,
      },
    };
  }

  if (trackerKey(adapter) !== artifact.trackerKey) {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked',
        blocked: [{ reason: 'different-project', message: 'this approved plan belongs to a different tracker project; prepare and approve a new plan here' }],
        nothingWritten: true,
      },
    };
  }

  // Re-run the test-case action's read-only validation before any Bug write (the strategy owns it).
  const refused = await strategy.testCase.preflight({ artifact, opts });
  if (refused) return refused;

  let used;
  try { used = markPlanUsed(opts.cwd, artifact.approvalId, opts.now); }
  catch (e) {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked',
        blocked: [{ reason: 'plan-state-unavailable', message: `could not reserve this approved plan for one-time execution: ${e.message}` }],
        nothingWritten: true,
      },
    };
  }
  if (used) {
    return {
      code: 2,
      out: {
        ok: false, mode: 'blocked', approvalId: artifact.approvalId, planConsumed: true,
        blocked: [{ reason: 'plan-already-used', message: used }], nothingWritten: true,
      },
    };
  }

  opts.writePhaseStarted = true;
  const bugResult = await strategy.createBug(
    bugArgs(artifact.flags, { execute: true }),
    { cwd: opts.cwd, fetch: opts.fetch, spec: artifact.bugSpec, adapter },
  );
  const testPlanned = artifact.approval.writePlan.filter((entry) => entry.scope === 'test-case');
  const agentCreated = (value) => semanticCreated(value, strategy.agentUrl);
  if (bugResult.code !== 0) {
    if (!bugResult.out.ledger) {
      return {
        code: bugResult.code,
        out: {
          ...await publicBlocked(strategy, bugResult.out, adapter),
          approvalId: artifact.approvalId,
          planConsumed: true,
        },
      };
    }
    return {
      code: 1,
      out: {
        ok: false, mode: 'executed', approvalId: artifact.approvalId,
        ledger: [
          ...strategy.semanticBugLedger(bugResult.out.ledger, artifact.bugSpec),
          ...notAttempted(testPlanned, 'the Bug filing did not complete'),
        ],
        created: { bug: agentCreated(bugResult.out.created || {}) },
      },
    };
  }

  const bugLedger = strategy.semanticBugLedger(bugResult.out.ledger, artifact.bugSpec);
  const tested = await strategy.testCase.execute({ artifact, bugResult, bugLedger, opts });
  if (tested) return tested;
  return {
    code: 0,
    out: {
      ok: true, mode: 'executed', approvalId: artifact.approvalId,
      ledger: bugLedger, created: { bug: agentCreated(bugResult.out.created) },
    },
  };
}

function trackerErrorOut(error, mode, wording) {
  return {
    ok: false, mode,
    error: {
      message: wording.failureMessage(error),
      operation: wording.operationName(error.op),
      status: error.status,
      ...(error.credentialHint ? { credentialHint: error.credentialHint } : {}),
    },
    nothingWritten: mode !== 'executed',
  };
}

async function run(argv, {
  cwd = process.cwd(), fetch, now = () => new Date().toISOString(), registry = defaultRegistry,
  resolveTracker: resolve = resolveTracker,
} = {}) {
  const cmd = argv[0];
  const rest = argv.slice(1);
  const opts = { cwd, fetch, now, writePhaseStarted: false };
  let wording = NEUTRAL_WORDING;
  try {
    if (cmd === 'context' || cmd === 'prepare' || cmd === 'execute') {
      // Resolve the adapter, then its strategy, before any request: a provider with an adapter
      // but no strategy is refused here, never answered by another provider's behavior.
      opts.adapter = resolve(cwd, { fetch });
      opts.strategy = registry.get(opts.adapter.name);
      wording = opts.strategy;
    }
    if (cmd === 'context') {
      const args = parseArgs(rest);
      const duplicateView = args['duplicate-view'] || 'shortlist';
      if (!['shortlist', 'all'].includes(duplicateView)) {
        return {
          code: 2,
          out: {
            ok: false, mode: 'blocked',
            error: { message: '--duplicate-view must be "shortlist" or "all"' },
            nothingWritten: true,
          },
        };
      }
      if (args.intent === true) {
        return {
          code: 2,
          out: { ok: false, mode: 'blocked', error: { message: 'context --intent requires a JSON file path' }, nothingWritten: true },
        };
      }
      const intent = args.intent
        ? readJson(path.resolve(cwd, args.intent), 'intent')
        : null;
      if (!intent && duplicateView === 'all') {
        return {
          code: 2,
          out: { ok: false, mode: 'blocked', error: { message: '--duplicate-view all requires --intent <intent.json>' }, nothingWritten: true },
        };
      }
      const intentParent = intent && intent[RAW_INTENT_CONTRACT.fields.parentStoryId];
      if (intent && nonEmpty(args.parent) && opts.strategy.parseParentRef(args.parent) !== opts.strategy.parseParentRef(intentParent)) {
        return {
          code: 2,
          out: {
            ok: false, mode: 'blocked',
            blocked: [{
              reason: 'parent-mismatch',
              message: `--parent ${JSON.stringify(args.parent)} does not match intent parentStoryId ${JSON.stringify(intentParent)}`,
            }],
            nothingWritten: true,
          },
        };
      }
      const runtime = await loadRuntime(cwd, opts.adapter, opts.strategy, {
        parentStoryId: intent ? intentParent : args.parent,
        refreshFields: Boolean(args['refresh-fields']),
        refreshBugs: Boolean(args['refresh-bugs']),
      });
      const context = opts.strategy.publicContext(runtime);
      if (runtime.blocked.length) {
        return { code: 2, out: { ok: false, mode: 'blocked', blocked: runtime.blocked, context, nothingWritten: true } };
      }
      if (intent) {
        const blocked = duplicateReviewInputBlocks(intent, opts.strategy);
        if (blocked.length) {
          return {
            code: 2,
            out: {
              ok: false, mode: 'blocked', blocked, ...context,
              duplicateReview: { ...pendingDuplicateReview(runtime), status: 'intent-invalid' },
              ...(args['emit-intent'] ? { intentTemplate: opts.strategy.intentScaffold(runtime) } : {}),
              nothingWritten: true,
            },
          };
        }
      }
      const duplicateOutput = intent
        ? buildDuplicateReview(runtime, intent, { view: duplicateView })
        : { duplicateReview: pendingDuplicateReview(runtime) };
      return {
        code: 0,
        out: {
          ok: true,
          mode: 'context',
          ...context,
          ...duplicateOutput,
          ...(intent ? watchlistOutput(runtime, intent) : {}),
          ...(args['emit-intent'] ? { intentTemplate: opts.strategy.intentScaffold(runtime) } : {}),
          nothingWritten: true,
        },
      };
    }
    if (cmd === 'prepare') return await prepare(rest, opts);
    if (cmd === 'execute') return await execute(rest, opts);
    return {
      code: 2,
      out: { ok: false, mode: 'blocked', error: { message: 'usage: bug-report.js <context|prepare|execute> [options]' }, nothingWritten: true },
    };
  } catch (e) {
    const writesMayHaveStarted = cmd === 'execute' && opts.writePhaseStarted;
    const mode = writesMayHaveStarted ? 'executed' : 'blocked';
    if (e instanceof TrackerError) return { code: 1, out: trackerErrorOut(e, mode, wording) };
    return {
      code: e.exitCode === 2 ? 2 : 1,
      out: { ok: false, mode, error: { message: e.message }, nothingWritten: !writesMayHaveStarted },
    };
  }
}
module.exports = {
  run, publicContext: defaultStrategy.publicContext, normalizeIntent: defaultStrategy.normalizeIntent,
  semanticBugPlan: defaultStrategy.semanticBugPlan, semanticTestPlan: defaultStrategy.semanticTestPlan,
  validateArtifact, ARTIFACT_KIND: defaultStrategy.ARTIFACT_KIND, ARTIFACT_VERSION,
};

if (require.main === module) {
  run(process.argv.slice(2)).then(({ code, out }) => {
    console.log(JSON.stringify(out));
    process.exitCode = code;
  });
}
