#!/usr/bin/env node
// create-bug.js — file a defect as an Azure DevOps Bug: validate EVERYTHING
// first (zero board writes), then — only behind --execute — run the fixed
// fail-closed write sequence with an exact per-write ledger.
//
// Rebuilt on the tracker layer (scripts/lib/tracker/): direct ADO REST over
// Node's built-in fetch. No az CLI, no process spawning, zero npm dependencies.
// The PAT is read from .env by the adapter (AZURE_PAT, legacy
// AZURE_DEVOPS_EXT_PAT / AZURE_DEVOPS_PAT) and sent only in the Authorization
// header — never printed, logged, or placed on a command line (invariant 5).
//
// DRY RUN (default) — the validation gate behind the skill's ONE approval:
//   parent exists and is a User Story; duplicate check (WIQL) — a dup-check
//   FAILURE blocks (fails CLOSED), a dup found blocks without --allow-duplicate;
//   every picklist value checked against the project's field cache
//   (.agentex/cache/tracker-fields-ado.json, rebuilt on --refresh-fields);
//   attachment structural check; a server-side validateOnly create. Output is
//   the full plan JSON: validated facts + every intended write with its route.
//   If the server rejects a value the cache accepted, the REAL current
//   allowedValues are re-fetched live and returned with cacheStale:true — the
//   refresh stays the user's call; nothing is retried.
//
// --execute — the write phase (D-5 order): re-validate (cheap stale-plan
//   guard; validateOnly was proven in the dry run) -> upload attachments (the
//   exact bytes the re-validation's structural check read) ->
//   create the Bug -> link the parent (System.LinkTypes.Hierarchy-Reverse, the
//   ONLY link) -> one json-patch setting ReproSteps HTML + AttachedFile
//   relations. First failure stops the sequence; the ledger reports every
//   intended write as done (id + url) or not-done (reason); created IDs are in
//   the JSON even when a later step throws. No auto-retry, no cleanup writes.
//
// Output: ONE JSON line (invariant 9). Exit codes:
//   dry run   0 = plan valid and ready | 2 = BLOCKED by validation | 1 = unexpected
//   --execute 0 = every intended write done | 1 = partial/failed (see ledger)
//             | 2 = refused before any write
//
// Flags: --spec <file.json> (one bug) OR --specs <a.json,b.json> (a batch: one
//        combined JSON line; --execute stops at the first bug that does not
//        finish cleanly), --execute, --allow-duplicate (one bug only; refused in
//        a batch, where each approved duplicate is "allowDuplicate": true in
//        that bug's spec),
//        --no-screenshots (deliberate evidence waiver), --force (attachment
//        structural-check override), --refresh-fields (rebuild the field cache).
//
// Attachments with identical bytes are attached once; the dropped copies are
// listed as validation.droppedDuplicateAttachments. A spec built by
// specs-from-run.js carries `source`; after a successful create the filed key
// is recorded in that run (run-summary.json defects[].filed + bugs/bug-list.md).
//
// Spec JSON shape — see SKILL.md. Required: title, severity, priority,
// parentStoryId, assignedTo, summary, steps, expected, actual. Severity and
// priority come from the user's choice at the gate — this script never invents
// them, and validates them against the PROJECT'S real picklist values.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const LIB = path.join(__dirname, '..', '..', '..', 'scripts', 'lib', 'tracker');
const { resolveTracker, TrackerError } = require(path.join(LIB, 'index.js'));
const fieldCache = require(path.join(LIB, 'cache.js'));
const { WritePlan } = require(path.join(LIB, 'ledger.js'));
const adf = require(path.join(LIB, 'adf.js'));

// ---- CLI arg parser: --key value / --key=value / --flag ----------------------
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) out[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
        else { out[a.slice(2)] = next; i++; }
      }
    } else out._.push(a);
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Last-line STRUCTURAL guard on an attachment (valid PNG/JPEG header + non-zero
// dims + not tiny). The thorough pass (blankness + bug-relatedness) lives in
// check-image.js + the agent's vision pass. The bytes it read ride along
// (never into the JSON): the upload sends exactly these, so a file swapped on
// disk after the check cannot reach the board.
function structuralCheck(file) {
  if (!fs.existsSync(file)) return { ok: false, reason: 'not-found' };
  const buf = fs.readFileSync(file);
  if (buf.length < 2 * 1024) return { ok: false, reason: `too-small (${buf.length}b)`, bytes: buf };
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
    if (!w || !h) return { ok: false, reason: 'zero-dimension', bytes: buf };
    return { ok: true, fmt: 'png', w, h, bytes: buf };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) return { ok: true, fmt: 'jpeg', bytes: buf };
  return { ok: false, reason: 'not-an-image (bad magic)', bytes: buf };
}

// ReproSteps HTML mirroring the template (timestamp+summary / steps / expected /
// actual + embedded screenshots / test config). Travels as a request BODY — no
// command-line length limit applies.
function buildReproHtml(spec, uploaded) {
  const ts = spec.timestamp || '';
  const stepsLi = spec.steps.map((s) => `<li>${esc(s)}</li>`).join('');
  const imgs = uploaded.map((u) => `<div><img src="${u.url}" alt="${esc(u.name)}"></div>`).join('');
  return [
    '<hr style="border-color:black;">',
    '<table><tbody><tr>',
    `<td style="vertical-align:top;padding:2px 7px;font-weight:bold;">${esc(ts)}</td>`,
    `<td style="vertical-align:top;padding:2px 7px 2px 10px;">${esc(spec.summary)}</td>`,
    '</tr></tbody></table>',
    '<hr style="border-color:black;">',
    '<table><tbody>',
    '<tr><td style="vertical-align:top;padding:2px 7px;font-weight:bold;">Steps:</td></tr>',
    `<tr><td style="vertical-align:top;padding:2px 7px;"><ol>${stepsLi}</ol></td></tr>`,
    '<tr><td style="vertical-align:top;padding:2px 7px;">',
    '<div style="padding-top:10px;text-decoration:underline;">Expected Result</div>',
    `<div>${esc(spec.expected)}</div>`,
    '<div><br></div>',
    '<div style="text-decoration:underline;">Actual Result</div>',
    `<div>${esc(spec.actual)}</div>`,
    imgs,
    '</td></tr>',
    '</tbody></table>',
    '<hr style="border-color:white;">',
    '<table><tbody><tr>',
    '<td style="vertical-align:top;padding:2px 7px;font-weight:bold;">Test Configuration:</td>',
    `<td style="vertical-align:top;padding:2px 7px 2px 100px;">${esc(spec.testConfig || 'Windows 11 / Chrome')}</td>`,
    '</tr></tbody></table>',
  ].join('');
}

const REQUIRED = ['title', 'severity', 'priority', 'parentStoryId', 'assignedTo', 'summary', 'steps', 'expected', 'actual'];
const PARENT_LINK = 'System.LinkTypes.Hierarchy-Reverse'; // the ONLY link this script creates

/* ════ Jira strategy (design §5.7) — the ADO path below is untouched ═════════
 * The write order INVERTS around the attachment step (Jira attaches to an
 * existing issue; ADO uploads then relates): create Bug → attach ×N → link
 * story — the inversion is visible in the plan the user approves; the ledger
 * contract is unchanged. The repro is an ADF doc composed from the structured
 * spec via adf.js; severity rides a severity-like CUSTOM field only when the
 * project's Bug screen has one (absent → omitted, and the plan says so —
 * priority still carries the recommendation); the bug→story link type comes
 * from spec/config with live options offered (Relates recommended, A-3) —
 * never invented.
 */

// Structured repro -> ADF (heading/summary/ordered steps/expected/actual/config).
function buildReproAdf(spec) {
  return adf.doc(
    adf.heading(3, 'Summary'),
    adf.paragraph(...(spec.timestamp ? [adf.strong(`${spec.timestamp} — `), spec.summary] : [spec.summary])),
    adf.heading(3, 'Steps'),
    adf.orderedList(spec.steps.map(String)),
    adf.heading(3, 'Expected Result'),
    adf.paragraph(spec.expected),
    adf.heading(3, 'Actual Result'),
    adf.paragraph(spec.actual),
    adf.heading(3, 'Test Configuration'),
    adf.paragraph(spec.testConfig || 'Windows 11 / Chrome'),
  );
}

// Assignee keywords (Jira only). Anything else is an email, a name, or a raw
// accountId — always resolved against the site, never sent unverified.
const ASSIGNEE_KEYWORDS = ['me', 'unassigned', 'story-assignee'];
const LINK_MODES = ['issueLink', 'parent'];
const ACCOUNT_ID = /^(\d+:[0-9a-f-]{36}|[0-9a-f]{24})$/i;

// Resolve spec.assignedTo to { accountId, displayName, resolvedFrom } or a
// block. Fails closed on every read error: nothing is ever assigned blind.
async function resolveJiraAssignee(adapter, raw, parentFields) {
  const value = String(raw || '').trim();
  const key = value.toLowerCase();
  if (key === 'unassigned') return { assignee: { accountId: null, resolvedFrom: 'unassigned' } };
  if (key === 'story-assignee') {
    const a = parentFields && parentFields.assignee;
    if (!a || !a.accountId) {
      return { block: { reason: 'story-has-no-assignee', message: 'assignee "story-assignee" was chosen, but the parent story has no assignee — ask the user for another assignee' } };
    }
    return { assignee: { accountId: a.accountId, displayName: a.displayName || null, resolvedFrom: 'story-assignee' } };
  }
  try {
    if (key === 'me') {
      const me = await adapter.currentUser();
      if (!me || !me.accountId) throw new Error('GET /myself returned no accountId');
      return { assignee: { accountId: me.accountId, displayName: me.displayName || null, resolvedFrom: 'me' } };
    }
    // An accountId: either an explicit "accountId:<id>" (any format), or a bare
    // value in one of the two shapes Jira Cloud issues.
    const prefixed = /^accountid:/i.test(value);
    const id = prefixed ? value.slice('accountId:'.length).trim() : value;
    if (prefixed && !id) {
      return { block: { reason: 'assignee-not-found', message: 'assignee "accountId:" carries no accountId' } };
    }
    if (prefixed || ACCOUNT_ID.test(value)) {
      let u = null;
      try { u = await adapter.getUser(id); }
      catch (e) { if (e.status !== 404) throw e; }
      if (!u || !u.accountId) {
        return { block: { reason: 'assignee-not-found', message: `no Jira user has accountId "${id}"` } };
      }
      return { assignee: { accountId: u.accountId, displayName: u.displayName || null, resolvedFrom: 'accountId' } };
    }
    const users = await adapter.findUser(value);
    const exact = users.filter((u) => String(u.emailAddress || '').toLowerCase() === key);
    const pool = exact.length ? exact : users;
    if (pool.length === 1) {
      return { assignee: { accountId: pool[0].accountId, displayName: pool[0].displayName || null, resolvedFrom: 'search' } };
    }
    return {
      block: {
        reason: pool.length === 0 ? 'assignee-not-found' : 'assignee-ambiguous',
        ...(pool.length ? { options: pool.map((u) => ({ accountId: u.accountId, displayName: u.displayName })) } : {}),
        message: pool.length === 0
          ? `no Jira user matches "${value}" — Jira assigns by accountId, so an unresolvable email blocks (fails closed). ` +
            'The email may be hidden by the user\'s profile visibility: use "me", "story-assignee", "unassigned" or an accountId'
          : `${pool.length} Jira users match "${value}" — ask the user which accountId, never pick silently`,
      },
    };
  } catch (e) {
    return { block: { reason: 'assignee-resolution-failed', message: `the assignee read failed — refusing to assign blind (fails closed): ${e.message}` } };
  }
}

async function runJiraBug(adapter, spec, args, cwd) {
  const mode = args.execute ? 'executed' : 'plan';
  const cfg = adapter.config;
  const blocked = [];
  const validation = {};

  // 0) what to create and how it hangs off the story: spec overrides config;
  //    the defaults keep the historic shape (a Bug + one issue link).
  const issueType = (spec.issueType && String(spec.issueType).trim()) || cfg.bugIssueType || 'Bug';
  const linkMode = (spec.linkMode && String(spec.linkMode).trim()) || cfg.bugLinkMode || 'issueLink';
  validation.issueType = issueType;
  validation.linkMode = linkMode;
  if (!LINK_MODES.includes(linkMode)) {
    blocked.push({
      reason: 'invalid-link-mode', value: linkMode, options: LINK_MODES,
      message: `link mode "${linkMode}" is not one of ${LINK_MODES.join(' | ')} (jira.bugLinkMode / spec.linkMode)`,
    });
  }
  const parentMode = linkMode === 'parent';

  // 1) parent story: exists and IS the configured story type.
  let storyKey = spec.parentStoryId;
  let parentFields = {};
  try {
    const wi = await adapter.getWorkItem(spec.parentStoryId);
    const f = (wi && wi.fields) || {};
    parentFields = f;
    storyKey = wi.key || spec.parentStoryId;
    validation.parent = {
      id: storyKey, type: (f.issuetype || {}).name || null,
      title: f.summary || null, state: (f.status || {}).name || null,
    };
    if (validation.parent.type !== cfg.storyType) {
      blocked.push({
        reason: 'parent-not-a-story',
        message: `parent ${spec.parentStoryId} is a "${validation.parent.type || '?'}", not a "${cfg.storyType}" — a Bug may only hang off a ${cfg.storyType}`,
      });
    }
  } catch (e) {
    blocked.push({ reason: 'parent-not-found', message: `parent story ${spec.parentStoryId} could not be read: ${e.message}` });
  }

  // 2) duplicate check — FAILS CLOSED (exact-title semantics via the adapter).
  try {
    const dupes = await adapter.findByTitle(issueType, spec.title);
    validation.duplicates = dupes;
    if (dupes.length && !args['allow-duplicate']) {
      blocked.push({
        reason: 'duplicate-title', ids: dupes,
        message: `${dupes.length} existing ${issueType}(s) share this exact title (${dupes.join(', ')}) — confirm with the user, then pass --allow-duplicate`,
      });
    }
  } catch (e) {
    blocked.push({ reason: 'dup-check-failed', message: `duplicate check failed — refusing to file blind (fails closed): ${e.message}` });
  }

  // 3) the issue type must exist here, and fit the link mode: Jira accepts a
  //    story as parent only for a sub-task type (validated against the real types).
  let issueTypes = [];
  try { issueTypes = await adapter.listIssueTypes(); }
  catch (e) { blocked.push({ reason: 'issue-types-unavailable', message: `the project's issue types could not be read: ${e.message}` }); }
  const typeMeta = issueTypes.find((t) => t.name === issueType);
  if (issueTypes.length && !typeMeta) {
    blocked.push({
      reason: issueType === 'Bug' ? 'no-bug-type' : 'issue-type-not-found', options: issueTypes.map((t) => t.name),
      message: `this project has no "${issueType}" issue type — real types: ${issueTypes.map((t) => t.name).join(', ')}. ` +
        'Fix jira.bugIssueType, or add the type on Jira (see references/tracker/jira-boards.md, "Project prerequisites")',
    });
  } else if (typeMeta && parentMode && !typeMeta.subtask) {
    blocked.push({
      reason: 'type-not-subtask', options: issueTypes.filter((t) => t.subtask).map((t) => t.name),
      message: `link mode "parent" needs a sub-task issue type, and "${issueType}" is not one — Jira only accepts a story as the parent of a sub-task. ` +
        'Choose a sub-task type, or use link mode "issueLink"',
    });
  } else if (typeMeta && !parentMode && typeMeta.subtask) {
    blocked.push({
      reason: 'subtask-needs-parent',
      message: `"${issueType}" is a sub-task type, so Jira requires a parent — set jira.bugLinkMode to "parent"`,
    });
  }

  // 4) assignee -> accountId (O5) — carried into the plan, never invented.
  let accountId = null;
  const resolved = await resolveJiraAssignee(adapter, spec.assignedTo, parentFields);
  if (resolved.block) blocked.push(resolved.block);
  else {
    accountId = resolved.assignee.accountId;
    validation.assignee = resolved.assignee;
  }
  validation.assigneeAccountId = accountId;

  // 5) createmeta cache (the chosen type's create screen): priority against the
  //    REAL names; the severity-like custom field discovered by display name —
  //    used only when the screen has one (absent → omitted, said on the screen).
  let cacheInfo = null; let fieldMap = {};
  try {
    cacheInfo = await fieldCache.ensure(cwd, adapter, { types: [issueType], refresh: Boolean(args['refresh-fields']) });
    fieldMap = (cacheInfo.cache.types[issueType] && cacheInfo.cache.types[issueType].fields) || {};
  } catch (e) {
    blocked.push({ reason: 'field-cache-failed', message: `field metadata could not be read: ${e.message}` });
  }
  if (cacheInfo) {
    for (const r of fieldCache.validateValues(cacheInfo.cache, issueType, [{ field: 'priority', value: spec.priority }])) {
      if (r.ok) continue;
      blocked.push({
        reason: r.reason, field: r.field, value: r.value,
        ...(r.allowedValues ? { allowedValues: r.allowedValues } : {}),
        message: r.reason === 'field-not-on-type'
          ? `field ${r.field} does not exist on this project's ${issueType} create screen`
          : `"${r.value}" is not a valid value for ${r.field} — valid: ${r.allowedValues.join(' | ')} (Jira priorities are names, not numbers)`,
      });
    }
  }
  let severityFieldId = null;
  try {
    const all = await adapter.listAllFields();
    const candidates = all.filter((f) => /severity/i.test(String(f.name || '')));
    severityFieldId = (candidates.find((f) => fieldMap[f.id]) || {}).id || null;
  } catch { /* discovery unavailable — treated as absent, said below */ }
  const hasSeverity = !(spec.severity === undefined || spec.severity === null || spec.severity === '');
  if (severityFieldId && !hasSeverity) {
    // The screen HAS a severity field, so the value is required — never inferred.
    const meta = fieldMap[severityFieldId] || {};
    blocked.push({
      reason: 'missing-required-field', field: 'severity', ...(meta.allowedValues ? { allowedValues: meta.allowedValues } : {}),
      message: `this project's ${issueType} screen has a severity field (${severityFieldId}), so spec.severity is required — ask the user, never infer it`,
    });
    validation.severity = { field: severityFieldId, value: null };
  } else if (severityFieldId) {
    const meta = fieldMap[severityFieldId] || {};
    if (meta.allowedValues && !meta.allowedValues.some((v) => String(v).trim() === String(spec.severity).trim())) {
      blocked.push({
        reason: 'invalid-value', field: severityFieldId, value: spec.severity, allowedValues: meta.allowedValues,
        message: `"${spec.severity}" is not a valid value for the severity field (${severityFieldId}) — valid: ${meta.allowedValues.join(' | ')}`,
      });
    }
    validation.severity = { field: severityFieldId, value: spec.severity };
  } else {
    validation.severity = {
      omitted: true,
      note: `no severity-like field on this project's ${issueType} screen — severity is omitted from the Jira create ` +
        '(say so on the consolidated screen); priority still carries the recommendation',
    };
  }
  if (spec.environment && !fieldMap.environment) {
    validation.environmentNote = `the environment field is not on this project's ${issueType} screen — omitted from the create`;
  }

  // 6) bug→story link. Parent mode: the story rides fields.parent on the create,
  //    so no link type is involved. Issue-link mode: spec/config type, checked
  //    against the LIVE options, Relates recommended (A-3).
  let linkType = null;
  if (!parentMode) {
    linkType = (spec.linkType && String(spec.linkType).trim()) || cfg.bugLinkType || null;
    let liveTypes = null;
    try { liveTypes = (await adapter.listLinkTypes()).map((l) => l.name); } catch { /* options unavailable */ }
    if (!linkType) {
      blocked.push({
        reason: 'missing-link-type',
        ...(liveTypes ? { options: liveTypes } : {}),
        message: 'no bug→story link type chosen — in link mode "issueLink" the bug is joined to the story by an issue link; ' +
          'ask the user in the ONE bundle round ("Relates" is the recommended default) or set jira.bugLinkType in config/project.json',
      });
    } else if (liveTypes && !liveTypes.includes(linkType)) {
      blocked.push({
        reason: 'link-type-not-found', options: liveTypes,
        message: `link type "${linkType}" is not one of this site's issue link types (${liveTypes.join(', ')}) — never invented`,
      });
    }
  }
  validation.linkType = linkType;

  // 7) attachment structural checks + evidence policy (unchanged discipline).
  const atts = spec.attachments || [];
  const checkedBytes = new Map(); // file -> the bytes the structural check read
  validation.attachments = atts.map((a) => {
    const c = structuralCheck(a);
    if (c.bytes) checkedBytes.set(a, c.bytes);
    return { file: a, ok: c.ok, ...(c.fmt ? { format: c.fmt } : {}), ...(c.w ? { width: c.w, height: c.h } : {}), ...(c.reason ? { reason: c.reason } : {}) };
  });
  const bad = validation.attachments.filter((a) => !a.ok);
  if (bad.length && !args.force) {
    blocked.push({
      reason: 'attachment-invalid', files: bad,
      message: `${bad.length} attachment(s) failed the structural check (${bad.map((b) => `${b.file}: ${b.reason}`).join('; ')}) — fix/drop them or pass --force`,
    });
  }
  if (atts.length === 0 && !args['no-screenshots']) {
    blocked.push({
      reason: 'no-evidence',
      message: 'no screenshots attached — bugs carry evidence; pass --no-screenshots only as a deliberate, user-confirmed waiver',
    });
  }

  // No server-side dry-run exists on Jira — the cache carried pre-gate
  // validation alone, and the consolidated screen is honest about it.
  validation.validateOnly = 'unsupported-on-jira';

  const fields = {
    summary: spec.title,
    description: buildReproAdf(spec),
    ...(spec.environment && fieldMap.environment ? { environment: spec.environment } : {}),
    priority: { name: String(spec.priority) },
    ...(severityFieldId && hasSeverity
      ? { [severityFieldId]: (fieldMap[severityFieldId] && fieldMap[severityFieldId].allowedValues) ? { value: spec.severity } : spec.severity }
      : {}),
    ...(accountId ? { assignee: { accountId } } : {}),
  };
  // Parent mode: the story is the sub-task's parent, set inside the create body.
  const relations = parentMode ? [{ rel: 'parent', targetId: storyKey }] : [];

  const cacheOut = cacheInfo
    ? { file: cacheInfo.file, rebuilt: cacheInfo.rebuilt, builtAt: cacheInfo.cache.builtAt, ...(cacheInfo.reason ? { reason: cacheInfo.reason } : {}) }
    : null;
  if (blocked.length) {
    return { code: 2, out: { ok: false, mode, blocked, validation, ...(cacheOut ? { cache: cacheOut } : {}) } };
  }

  if (!args.execute) {
    const plan = [];
    const dCreate = await adapter.createWorkItem(issueType, { fields, relations }, { execute: false });
    plan.push({
      step: 'create-bug',
      describe: `${dCreate.method} ${dCreate.url}${parentMode ? ` (a ${issueType} with parent ${storyKey} — the only link)` : ''}`,
      request: dCreate,
    });
    for (const a of atts) {
      const d = await adapter.uploadAttachment(a, { issueId: '{new-bug-key}', execute: false });
      plan.push({ step: 'upload-attachment', describe: `${d.method} ${d.url} (after the create — Jira attaches to an existing issue)`, file: a, request: d });
    }
    if (!parentMode) {
      const dLink = await adapter.addRelation('{new-bug-key}', linkType, storyKey, { execute: false });
      plan.push({ step: 'link-story', describe: `${dLink.method} ${dLink.url} (${linkType} -> ${storyKey}, the only link)`, request: dLink });
    }
    return { code: 0, out: { ok: true, mode: 'plan', validation, plan, cache: cacheOut } };
  }

  // ---- WRITE PHASE: create → attach ×N → link (§5.7); parent mode has no
  //      link step because the create already set the parent ----------------
  const uploaded = [];
  let bugKey = null; let bugUrl = null;
  const intents = [
    {
      step: 'create-bug',
      describe: `create the ${issueType}${parentMode ? ` under ${storyKey}` : ''} (POST /rest/api/3/issue)`,
      run: async () => {
        const r = await adapter.createWorkItem(issueType, { fields, relations }, { execute: true });
        bugKey = r.id; bugUrl = r.url;
        return { id: r.id, url: r.url };
      },
    },
    ...atts.map((a) => ({
      step: 'upload-attachment',
      describe: `attach ${path.basename(a)} (POST /rest/api/3/issue/{key}/attachments, multipart)`,
      run: async () => {
        const u = await adapter.uploadAttachment(a, { issueId: bugKey, execute: true, bytes: checkedBytes.get(a) });
        uploaded.push(u);
        return { id: u.id, url: u.url };
      },
    })),
    ...(parentMode ? [] : [{
      step: 'link-story',
      describe: `link the ${issueType} -> story ${storyKey} (${linkType}, POST /rest/api/3/issueLink — the only link)`,
      run: async () => {
        await adapter.addRelation(bugKey, linkType, storyKey, { execute: true });
        return { id: bugKey, url: bugUrl };
      },
    }]),
  ];
  const ledger = await new WritePlan(intents).execute();
  const allDone = ledger.every((l) => l.status === 'done');
  return {
    code: allDone ? 0 : 1,
    out: {
      ok: allDone,
      mode: 'executed',
      ledger,
      created: { ...(bugKey ? { bugId: bugKey, url: bugUrl } : {}), attachments: uploaded },
      ...(cacheOut ? { cache: cacheOut } : {}),
    },
  };
}

// ---- validation phase (shared by dry run and the pre-write guard) ------------
// Reads + local checks only — NOTHING here writes to the board.
async function validate(adapter, spec, args, cwd) {
  const cfg = adapter.config;
  const blocked = [];
  const validation = {};
  let cacheStale = false;

  // 1) parent exists and is a User Story
  let parentFields = {};
  try {
    const parent = await adapter.getWorkItem(spec.parentStoryId);
    parentFields = (parent && parent.fields) || {};
    const type = parentFields['System.WorkItemType'];
    if (type !== 'User Story') {
      blocked.push({
        reason: 'parent-not-a-user-story',
        message: `parent #${spec.parentStoryId} is a "${type || '?'}", not a User Story — a Bug may only hang off a User Story`,
      });
    }
    validation.parent = {
      id: spec.parentStoryId, type: type || null,
      title: parentFields['System.Title'] || null, state: parentFields['System.State'] || null,
    };
  } catch (e) {
    blocked.push({ reason: 'parent-not-found', message: `parent story #${spec.parentStoryId} could not be read: ${e.message}` });
  }

  // 2) duplicate check — FAILS CLOSED: an unanswerable dup check blocks the filing.
  try {
    const dupes = await adapter.findByTitle('Bug', spec.title);
    validation.duplicates = dupes;
    if (dupes.length && !args['allow-duplicate']) {
      blocked.push({
        reason: 'duplicate-title', ids: dupes,
        message: `${dupes.length} existing Bug(s) share this exact title (#${dupes.join(', #')}) — confirm with the user, then pass --allow-duplicate`,
      });
    }
  } catch (e) {
    blocked.push({ reason: 'dup-check-failed', message: `duplicate check failed — refusing to file blind (fails closed): ${e.message}` });
  }

  // 3) field cache + picklist validation against the PROJECT'S real values
  let cacheInfo = null; let fieldMap = {};
  try {
    cacheInfo = await fieldCache.ensure(cwd, adapter, { types: ['Bug'], refresh: Boolean(args['refresh-fields']) });
    fieldMap = (cacheInfo.cache.types.Bug && cacheInfo.cache.types.Bug.fields) || {};
  } catch (e) {
    blocked.push({ reason: 'field-cache-failed', message: `field metadata could not be read: ${e.message}` });
  }

  const areaPath = spec.areaPath || cfg.areaPath || parentFields['System.AreaPath'] || null;
  const iterationPath = spec.iterationPath || cfg.iterationPath || parentFields['System.IterationPath'] || null;
  const envVal = spec.environment || cfg.environment || null;
  const catVal = spec.bugCategory || cfg.bugCategory || null;
  // ValueArea: an explicit value (spec/config) is validated as-is; the historic
  // 'Business' default is applied only when the project's Bug type HAS the field.
  const valueAreaExplicit = spec.valueArea || cfg.valueArea || null;
  const valueArea = valueAreaExplicit || (fieldMap['Microsoft.VSTS.Common.ValueArea'] ? 'Business' : null);

  const toValidate = [
    { field: 'Microsoft.VSTS.Common.Severity', value: spec.severity },
    { field: 'Microsoft.VSTS.Common.Priority', value: spec.priority },
    ...(valueArea ? [{ field: 'Microsoft.VSTS.Common.ValueArea', value: valueArea }] : []),
    ...(envVal ? [{ field: 'Custom.Environment', value: envVal }] : []),
    ...(catVal ? [{ field: 'Custom.BugCategory', value: catVal }] : []),
  ];
  if (cacheInfo) {
    const results = fieldCache.validateValues(cacheInfo.cache, 'Bug', toValidate);
    validation.fields = results;
    for (const r of results) {
      if (r.ok) continue;
      // An invalid value blocks the run; the correction is for the run only —
      // the consumer's config is never rewritten (invariant 11).
      blocked.push({
        reason: r.reason, field: r.field, value: r.value,
        ...(r.allowedValues ? { allowedValues: r.allowedValues } : {}),
        message: r.reason === 'field-not-on-type'
          ? `field ${r.field} does not exist on this project's Bug type — drop it from the spec/config for this run`
          : `"${r.value}" is not a valid value for ${r.field} — valid: ${r.allowedValues.join(' | ')}`,
      });
    }
  }

  // 4) attachment structural checks + evidence policy
  const atts = spec.attachments || [];
  const checkedBytes = new Map(); // file -> the bytes the structural check read
  validation.attachments = atts.map((a) => {
    const c = structuralCheck(a);
    if (c.bytes) checkedBytes.set(a, c.bytes);
    return { file: a, ok: c.ok, ...(c.fmt ? { format: c.fmt } : {}), ...(c.w ? { width: c.w, height: c.h } : {}), ...(c.reason ? { reason: c.reason } : {}) };
  });
  const bad = validation.attachments.filter((a) => !a.ok);
  if (bad.length && !args.force) {
    blocked.push({
      reason: 'attachment-invalid', files: bad,
      message: `${bad.length} attachment(s) failed the structural check (${bad.map((b) => `${b.file}: ${b.reason}`).join('; ')}) — fix/drop them or pass --force`,
    });
  }
  if (atts.length === 0 && !args['no-screenshots']) {
    blocked.push({
      reason: 'no-evidence',
      message: 'no screenshots attached — bugs carry evidence; pass --no-screenshots only as a deliberate, user-confirmed waiver',
    });
  }

  // The fields the create will send (title always; paths only when resolvable).
  const fields = {
    'System.Title': spec.title,
    ...(areaPath ? { 'System.AreaPath': areaPath } : {}),
    ...(iterationPath ? { 'System.IterationPath': iterationPath } : {}),
    'System.AssignedTo': spec.assignedTo,
    'Microsoft.VSTS.Common.Priority': Number(spec.priority),
    'Microsoft.VSTS.Common.Severity': spec.severity,
    ...(valueArea ? { 'Microsoft.VSTS.Common.ValueArea': valueArea } : {}),
    ...(envVal ? { 'Custom.Environment': envVal } : {}),
    ...(catVal ? { 'Custom.BugCategory': catVal } : {}),
  };

  // 5) server-side validateOnly create — dry run only (D-5: proven once, not re-proven
  // during --execute, where the real create carries the same validation server-side).
  if (!args.execute && blocked.length === 0 && adapter.capabilities.validateOnly) {
    try {
      await adapter.createWorkItem('Bug', { fields }, { validateOnly: true, execute: true });
      validation.validateOnly = 'passed';
    } catch (e) {
      // The server rejected what the cache accepted — re-fetch the REAL current
      // allowedValues live (no error-prose parsing, no cache write, no retry).
      const staleFields = [];
      try {
        const live = await fieldCache.liveFieldMap(adapter, 'Bug');
        for (const { field } of toValidate) {
          const cached = fieldMap[field] && fieldMap[field].allowedValues;
          const cur = live[field] && live[field].allowedValues;
          if (JSON.stringify(cached) !== JSON.stringify(cur)) {
            staleFields.push({ field, allowedValues: cur || null });
          }
        }
      } catch { /* live read failed — the server message still blocks the run */ }
      cacheStale = staleFields.length > 0;
      validation.validateOnly = 'rejected';
      blocked.push({
        reason: 'server-rejected-create',
        status: e.status ?? null,
        serverMessage: e.serverMessage || e.message,
        ...(staleFields.length ? { fields: staleFields } : {}),
        message: cacheStale
          ? 'the server rejected a value the cache accepted — the field cache is stale; the real current options are included, ask the user and offer --refresh-fields'
          : 'the server rejected the create during validateOnly — nothing was written',
      });
    }
  }

  return { blocked, validation, fields, atts, checkedBytes, cacheInfo, cacheStale };
}

// ---- identical screenshots ----------------------------------------------------
// The same bytes attached twice add nothing and cost an upload: keep the first,
// list each dropped copy (with the file it duplicates) for the consolidated
// screen. A file that cannot be read stays in, for the structural check to judge.
function dedupeAttachments(files) {
  const seen = new Map(); const kept = []; const dropped = [];
  for (const f of files || []) {
    let hash = null;
    try { hash = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { /* unreadable */ }
    if (hash && seen.has(hash)) { dropped.push({ file: f, sameAs: seen.get(hash) }); continue; }
    if (hash) seen.set(hash, f);
    kept.push(f);
  }
  return { kept, dropped };
}

// ---- record the filed key back into the run ------------------------------------
// Only for specs built by specs-from-run.js (spec.source). Local files only:
// run-summary.json gets defects[i].filed, and bugs/bug-list.md gets a regenerated
// "Filed in tracker" section. A recording failure never changes the filing result.
const FILED_START = '<!-- agentex:filed:start -->';
const FILED_END = '<!-- agentex:filed:end -->';
function recordFiled(source, created, trackerName) {
  const runDir = source.runDir;
  const summaryFile = path.join(runDir, 'run-summary.json');
  const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
  const d = (summary.defects || []).find((x) => String(x.id) === String(source.defectId));
  if (!d) throw new Error(`defect ${source.defectId} is not in ${summaryFile}`);
  d.filed = { tracker: trackerName, id: created.bugId, url: created.url || null, filedAt: new Date().toISOString() };
  fs.writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);

  const listFile = path.join(runDir, 'bugs', 'bug-list.md');
  const rows = (summary.defects || []).filter((x) => x.filed)
    .map((x) => `| ${x.id} | ${String(x.title).replace(/\|/g, '\\|')} | [${x.filed.id}](${x.filed.url || ''}) |`);
  const section = [FILED_START, '## Filed in tracker', '', '| Defect | Title | Tracker item |', '|---|---|---|', ...rows, FILED_END].join('\n');
  let text = fs.existsSync(listFile) ? fs.readFileSync(listFile, 'utf8') : '';
  const a = text.indexOf(FILED_START); const b = text.indexOf(FILED_END);
  text = a !== -1 && b > a ? `${text.slice(0, a)}${section}${text.slice(b + FILED_END.length)}` : `${text.replace(/\s*$/, '')}\n\n${section}\n`;
  fs.mkdirSync(path.dirname(listFile), { recursive: true });
  fs.writeFileSync(listFile, text);
  return { runSummary: summaryFile, bugList: listFile, defectId: source.defectId, id: created.bugId };
}

// ---- main ---------------------------------------------------------------------
// Returns { code, out }; prints nothing. opts.fetch is the offline-test seam.
// --specs a.json,b.json files several bugs in one call (runBatch); --spec files one.
async function run(argv, opts = {}) {
  const args = parseArgs(argv);
  if (args.specs && args.specs !== true) return runBatch(argv, args, opts);
  const ctx = {};
  const res = await runOne(argv, opts, ctx);
  if (ctx.dropped && ctx.dropped.length) {
    if (res.out.validation) res.out.validation.droppedDuplicateAttachments = ctx.dropped;
    else res.out.droppedDuplicateAttachments = ctx.dropped;
  }
  const created = res.out.created;
  if (args.execute && ctx.spec && ctx.spec.source && created && created.bugId) {
    try { res.out.recorded = recordFiled(ctx.spec.source, created, ctx.trackerName); }
    catch (e) { res.out.recordError = `the bug was filed, but recording it in the run failed: ${e.message}`; }
  }
  return res;
}

// One call, several specs, one combined JSON line. Dry run: every spec is
// validated (nothing is written), so the screen can show the whole batch.
// --execute: specs run in order and the batch STOPS at the first spec that does
// not finish cleanly; the rest are reported not-run. No retry, no cleanup.
async function runBatch(argv, args, opts) {
  const mode = args.execute ? 'executed' : 'plan';
  const files = String(args.specs).split(',').map((s) => s.trim()).filter(Boolean);
  if (args.spec) return { code: 2, out: { ok: false, mode, error: { message: 'pass --spec or --specs, not both' } } };
  // One flag must never approve the duplicates of every bug in a batch: the
  // approval names each duplicate, so it is carried per spec.
  if (args['allow-duplicate']) {
    return {
      code: 2,
      out: { ok: false, mode, error: { message: '--allow-duplicate is refused in a batch — set "allowDuplicate": true in the spec of each bug whose duplicate the user approved' } },
    };
  }
  const base = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--specs') { i++; continue; }
    if (argv[i].startsWith('--specs=')) continue;
    base.push(argv[i]);
  }
  const results = []; let stopped = false; let code = 0;
  for (const file of files) {
    if (stopped) { results.push({ spec: file, status: 'not-run', reason: 'an earlier bug in this batch did not finish cleanly — the batch stopped there' }); continue; }
    const r = await run([...base, '--spec', file], opts);
    results.push({ spec: file, code: r.code, ...r.out });
    code = Math.max(code, r.code);
    if (args.execute && r.code !== 0) stopped = true;
  }
  const ok = results.every((r) => r.code === 0);
  return {
    code: ok ? 0 : code || 1,
    out: { ok, mode, batch: true, total: files.length, ...(stopped ? { stoppedAfter: results.find((r) => r.code && r.code !== 0).spec } : {}), results },
  };
}

async function runOne(argv, { cwd = process.cwd(), fetch } = {}, ctx = {}) {
  const args = parseArgs(argv);
  const mode = args.execute ? 'executed' : 'plan';
  try {
    // CI guard (invariant 4 / ci-quality-gate): CI mode performs no tracker writes
    // of any kind — refuse --execute BEFORE any read; bug filing stays interactive.
    // The tracker adapter carries the same choke-point guard one level down.
    if (args.execute && process.env.AGENTEX_CI === '1') {
      return {
        code: 2,
        out: { ok: false, mode, blocked: [{ reason: 'ci-mode', message: 'tracker writes are disabled in CI (AGENTEX_CI=1) — bug filing stays interactive; file this defect from an interactive session' }] },
      };
    }
    if (!args.spec) return { code: 2, out: { ok: false, mode, error: { message: '--spec <file.json> is required' } } };
    let spec;
    try { spec = JSON.parse(fs.readFileSync(args.spec, 'utf8')); }
    catch (e) { return { code: 2, out: { ok: false, mode, error: { message: `could not read spec: ${e.message}` } } }; }
    ctx.spec = spec;
    // A per-bug duplicate approval (the only form a batch accepts).
    if (spec.allowDuplicate === true) args['allow-duplicate'] = true;
    if (Array.isArray(spec.attachments)) {
      const { kept, dropped } = dedupeAttachments(spec.attachments);
      spec.attachments = kept;
      ctx.dropped = dropped;
    }

    // Resolving the tracker reads config only (no network), so the required-field
    // check below still runs before any read.
    const adapter = resolveTracker(cwd, { fetch });
    const isJira = adapter.name === 'jira';
    ctx.trackerName = adapter.name;

    // Required fields are never inferred — missing means BLOCKED, before any read.
    // On Jira, severity is required later only when the create screen has a
    // severity field (runJiraBug checks that against the real screen).
    const required = isJira ? REQUIRED.filter((k) => k !== 'severity') : REQUIRED;
    const missing = required.filter((k) => spec[k] === undefined || spec[k] === null || spec[k] === '');
    if (!missing.includes('steps') && (!Array.isArray(spec.steps) || spec.steps.length === 0)) missing.push('steps');
    if (missing.length) {
      return {
        code: 2,
        out: { ok: false, mode, blocked: missing.map((k) => ({ reason: 'missing-required-field', field: k, message: `spec.${k} is required — ask the user, never infer it` })) },
      };
    }

    if (isJira) return await runJiraBug(adapter, spec, args, cwd);
    if (ASSIGNEE_KEYWORDS.includes(String(spec.assignedTo).trim().toLowerCase())) {
      return {
        code: 2,
        out: { ok: false, mode, blocked: [{ reason: 'assignee-keyword-unsupported', field: 'assignedTo', message: `assignee "${spec.assignedTo}" is a Jira-only keyword — on Azure DevOps give the assignee's email` }] },
      };
    }
    const { blocked, validation, fields, atts, checkedBytes, cacheInfo, cacheStale } = await validate(adapter, spec, args, cwd);
    const cacheOut = cacheInfo
      ? { file: cacheInfo.file, rebuilt: cacheInfo.rebuilt, builtAt: cacheInfo.cache.builtAt, ...(cacheInfo.reason ? { reason: cacheInfo.reason } : {}) }
      : null;

    if (blocked.length) {
      return { code: 2, out: { ok: false, mode, blocked, validation, ...(cacheOut ? { cache: cacheOut } : {}), ...(cacheStale ? { cacheStale: true } : {}) } };
    }

    if (!args.execute) {
      // The PLAN: every intended write, in order, with its exact route — rendered
      // by the agent on the consolidated screen. Nothing has been written.
      const plannedUploads = atts.map((a) => ({ name: path.basename(a), url: '{attachment-url}' }));
      const plan = [];
      for (const a of atts) {
        const d = await adapter.uploadAttachment(a, { execute: false });
        plan.push({ step: 'upload-attachment', describe: `${d.method} ${d.url}`, file: a, request: d });
      }
      const dCreate = await adapter.createWorkItem('Bug', { fields }, { execute: false });
      plan.push({ step: 'create-bug', describe: `${dCreate.method} ${dCreate.url}`, request: dCreate });
      const dLink = await adapter.addRelation('{new-bug-id}', PARENT_LINK, spec.parentStoryId, { execute: false });
      plan.push({ step: 'link-parent', describe: `${dLink.method} ${dLink.url} (${PARENT_LINK} -> #${spec.parentStoryId}, the only link)`, request: dLink });
      const dPatch = await adapter.updateWorkItem('{new-bug-id}', {
        fields: { 'Microsoft.VSTS.TCM.ReproSteps': buildReproHtml(spec, plannedUploads) },
        addRelations: plannedUploads.map((u) => ({ rel: 'AttachedFile', url: u.url, attributes: { comment: u.name } })),
      }, { execute: false });
      plan.push({ step: 'set-repro-and-evidence', describe: `${dPatch.method} ${dPatch.url}`, request: dPatch });
      return { code: 0, out: { ok: true, mode: 'plan', validation, plan, cache: cacheOut } };
    }

    // ---- WRITE PHASE (only past explicit --execute, i.e. past the user's one approval)
    const uploaded = [];
    let bugId = null; let bugUrl = null;
    const intents = [
      ...atts.map((a) => ({
        step: 'upload-attachment',
        describe: `upload ${path.basename(a)} (POST _apis/wit/attachments)`,
        run: async () => {
          const u = await adapter.uploadAttachment(a, { execute: true, bytes: checkedBytes.get(a) });
          uploaded.push(u);
          return { id: u.id, url: u.url };
        },
      })),
      {
        step: 'create-bug',
        describe: 'create the Bug (POST _apis/wit/workitems/$Bug)',
        run: async () => {
          const r = await adapter.createWorkItem('Bug', { fields }, { execute: true });
          bugId = r.id; bugUrl = r.url;
          return { id: r.id, url: r.url };
        },
      },
      {
        step: 'link-parent',
        describe: `link parent User Story #${spec.parentStoryId} (${PARENT_LINK} — the only link)`,
        run: async () => {
          await adapter.addRelation(bugId, PARENT_LINK, spec.parentStoryId, { execute: true });
          return { id: bugId, url: bugUrl };
        },
      },
      {
        step: 'set-repro-and-evidence',
        describe: 'set ReproSteps HTML + attach evidence (PATCH _apis/wit/workitems/{id}, json-patch)',
        run: async () => {
          await adapter.updateWorkItem(bugId, {
            fields: { 'Microsoft.VSTS.TCM.ReproSteps': buildReproHtml(spec, uploaded) },
            addRelations: uploaded.map((u) => ({ rel: 'AttachedFile', url: u.url, attributes: { comment: u.name } })),
          }, { execute: true });
          return { id: bugId, url: bugUrl };
        },
      },
    ];

    const ledger = await new WritePlan(intents).execute();
    const allDone = ledger.every((l) => l.status === 'done');
    return {
      code: allDone ? 0 : 1,
      out: {
        ok: allDone,
        mode: 'executed',
        ledger,
        // Created IDs are ALWAYS surfaced, even when a later step threw.
        created: { ...(bugId ? { bugId, url: bugUrl } : {}), attachments: uploaded },
        ...(cacheOut ? { cache: cacheOut } : {}),
      },
    };
  } catch (e) {
    if (e instanceof TrackerError) {
      return { code: 1, out: { ok: false, mode, error: { message: e.message, op: e.op, status: e.status, serverMessage: e.serverMessage, ...(e.credentialHint ? { credentialHint: e.credentialHint } : {}) } } };
    }
    return { code: e.exitCode === 2 ? 2 : 1, out: { ok: false, mode, error: { message: e.message } } };
  }
}

module.exports = { run };

if (require.main === module) {
  run(process.argv.slice(2)).then(({ code, out }) => {
    console.log(JSON.stringify(out));
    // After a fetch, force-exiting crashes libuv on Windows (open undici handles).
    // Print, set the exit code, and let the event loop drain instead.
    process.exitCode = code;
  });
}
