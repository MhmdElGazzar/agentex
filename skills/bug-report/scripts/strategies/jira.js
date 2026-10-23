'use strict';
// strategies/jira.js — the Jira bug-filing strategy: the same context -> prepare -> execute flow
// the ADO strategy serves, with Jira's shapes. A Bug hangs off a story only by an issue link of a
// chosen type; recall over precision means the parent-scoped duplicate candidates are every Bug
// linked to the story (any link type, either direction) plus its Bug sub-tasks. The Bug's own
// mechanics (create -> attach xN -> link, severity-field discovery, assignee accountId, link-type
// validation) are create-bug.js's, unchanged. There is no test-plan surface on Jira: a test-case
// action other than "none" is refused before any request (testPlans/testRuns capability flags).
const path = require('node:path');

const TRACKER_LIB = path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker');
const fieldCache = require(path.join(TRACKER_LIB, 'cache.js'));
const { toPlainText } = require(path.join(TRACKER_LIB, 'adf.js'));
const createBug = require('../create-bug.js');
const bugCache = require('../bug-cache.js');
const {
  RAW_INTENT_CONTRACT, buildScaffoldSection, nonEmpty, missing, normalizeEvidence,
} = require('../intent-contract.js');

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const CANDIDATE_FIELDS = Object.freeze(['summary', 'status', 'issuetype', 'description']);
const SUMMARY_CAP = 500;
const AGENT_SUPPLIED = new Set(['summary', 'description', 'priority', 'assignee', 'environment']);
const AUTOMATIC = new Set(['project', 'issuetype', 'reporter']);
const ADO_ONLY_INTENT_KEYS = Object.freeze(['bugCategory', 'valueArea']);
const ADO_ONLY_TEST_KEYS = Object.freeze(['planId', 'suiteId', 'testCaseId', 'title', 'comment', 'runName']);
const TEST_GAP = 'this tracker has no test plans or runs; file the Bug without a test-case action';

const OPERATION_NAMES = Object.freeze({
  getWorkItem: 'issue lookup',
  getWorkItems: 'batch issue lookup',
  listFields: 'field metadata lookup',
  listAllFields: 'field metadata lookup',
  listIssueTypes: 'issue-type lookup',
  listLinkTypes: 'link-type lookup',
  findUser: 'user lookup',
  findByTitle: 'duplicate check',
  query: 'duplicate search',
  whoami: 'identity check',
  createWorkItem: 'issue creation',
  uploadAttachment: 'evidence upload',
  addRelation: 'issue link',
});

const FIELD_NAMES = Object.freeze({
  summary: 'title', description: 'reproduction details', priority: 'priority',
  assignee: 'assignee', environment: 'environment', issuetype: 'issue type', status: 'state',
});

function fieldName(ref) {
  if (FIELD_NAMES[ref]) return FIELD_NAMES[ref];
  if (/^customfield_\d+$/.test(String(ref))) return 'project field';
  return String(ref);
}

function sanitize(value, fallback = 'operation failed') {
  let message = nonEmpty(value) ? String(value) : fallback;
  for (const [operation, name] of Object.entries(OPERATION_NAMES)) message = message.split(operation).join(name);
  return message
    .replace(/https?:\/\/[^\s)'"<>]+/gi, '[Jira request]')
    .replace(/\/rest\/(?:api|agile)\/[^\s)'"<>]+/gi, 'Jira request')
    .replace(/\s*\(\[Jira request\]\)/g, '')
    .replace(/\bcustomfield_\d+\b/g, 'project field');
}

function operationName(value) {
  return OPERATION_NAMES[value] || sanitize(value || 'Jira operation');
}

function failureMessage(error) {
  if (!error) return 'operation failed without a result';
  if (nonEmpty(error.serverMessage)) return sanitize(error.serverMessage);
  const operation = error.op || error.operation;
  if (operation) return `${operationName(operation)} failed${error.status ? ` (HTTP ${error.status})` : ''}`;
  return sanitize(error.message);
}

function resultMessage(out) {
  if (!out) return 'operation failed without a result';
  if (Array.isArray(out.blocked) && out.blocked.length) {
    return out.blocked.map((b) => sanitize(b.serverMessage || b.message || b.reason)).join('; ');
  }
  return out.error && (out.error.serverMessage || out.error.message) ? failureMessage(out.error) : 'operation failed';
}

// A browse URL is for the agent; a REST route is not.
function agentUrl(value) {
  if (!nonEmpty(value) || /\/rest\/(?:api|agile)\//i.test(String(value))) return null;
  return String(value);
}

function parseParentRef(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  return KEY_RE.test(text) ? text.toUpperCase() : null;
}

function sameRef(a, b) {
  const left = parseParentRef(a);
  return Boolean(left && left === parseParentRef(b));
}

const webUrlOf = (adapter, key) => (typeof adapter.webUrl === 'function' ? adapter.webUrl(key) : null);

function issueSummary(adapter, wi, fallbackKey) {
  const f = (wi && wi.fields) || {};
  const key = (wi && wi.key) || fallbackKey;
  return {
    id: key,
    type: (f.issuetype || {}).name || null,
    title: f.summary || null,
    state: (f.status || {}).name || null,
    ...(webUrlOf(adapter, key) ? { url: webUrlOf(adapter, key) } : {}),
  };
}

function capped(text) {
  return text.length > SUMMARY_CAP ? `${text.slice(0, SUMMARY_CAP)}…` : text;
}

function candidateOf(adapter, wi, key) {
  const f = (wi && wi.fields) || {};
  const repro = capped(toPlainText(f.description).replace(/\s+/g, ' ').trim());
  return {
    id: key, type: 'Bug', title: f.summary || null, state: (f.status || {}).name || null,
    url: webUrlOf(adapter, key),
    ...(repro ? { reproductionSummary: repro } : {}),
  };
}

// ── runtime reads ────────────────────────────────────────────────────────────────────────────
// The Bug type must exist before the field cache is asked for it (no-bug-type lists the real
// types); the severity-like field and the live link types are read once, here.
async function readFields(adapter, cwd, { refresh = false } = {}) {
  const blocked = [];
  let issueTypes = [];
  try { issueTypes = await adapter.listIssueTypes(); }
  catch (e) { blocked.push({ reason: 'issue-types-unavailable', message: `the project's issue types could not be read: ${failureMessage(e)}` }); }
  if (issueTypes.length && !issueTypes.some((t) => t.name === 'Bug')) {
    blocked.push({
      reason: 'no-bug-type', options: issueTypes.map((t) => t.name),
      message: `this project has no "Bug" issue type — real types: ${issueTypes.map((t) => t.name).join(', ')}. Add the Bug type to the project (see references/tracker/jira-boards.md, "Project prerequisites")`,
    });
  }
  if (blocked.length) return { cacheInfo: null, fieldMap: {}, blocked, severityFieldId: null, linkTypes: null };

  const cacheInfo = await fieldCache.ensure(cwd, adapter, { types: ['Bug'], refresh });
  const fieldMap = (cacheInfo.cache.types.Bug && cacheInfo.cache.types.Bug.fields) || {};
  let severityFieldId = null;
  try {
    const all = await adapter.listAllFields();
    severityFieldId = (all.filter((f) => /severity/i.test(String(f.name || ''))).find((f) => fieldMap[f.id]) || {}).id || null;
  } catch { /* discovery unavailable: treated as absent, and the screen says so */ }
  let linkTypes = null;
  try { linkTypes = (await adapter.listLinkTypes()).map((l) => l.name); } catch { /* options unavailable */ }
  return { cacheInfo, fieldMap, blocked, severityFieldId, linkTypes };
}

async function readTemplate() {
  return { template: { configured: false }, templateFields: {}, blocked: [] };
}

async function readParent(adapter, ref) {
  const blocked = [];
  const key = parseParentRef(ref);
  if (!key) {
    blocked.push({ reason: 'invalid-parent', message: 'parent story key must look like PROJ-123' });
    return { parent: null, parentRaw: null, blocked };
  }
  let parent = null; let parentRaw = null;
  try {
    parentRaw = await adapter.getWorkItem(key);
    parent = issueSummary(adapter, parentRaw, key);
    if (parent.type !== adapter.config.storyType) {
      blocked.push({
        reason: 'parent-not-a-story',
        message: `parent ${key} is a ${JSON.stringify(parent.type || 'unknown type')}, not a ${JSON.stringify(adapter.config.storyType)}`,
      });
    }
  } catch (e) {
    blocked.push({ reason: 'parent-unavailable', message: `parent story ${key} could not be read: ${failureMessage(e)}` });
  }
  return { parent, parentRaw, blocked };
}

// An anonymous Jira search answers "no duplicates" with a 200: the identity is asked first.
async function beforeDiscovery(adapter) {
  await adapter.whoami();
}

// Every Bug linked to the story (any link type, either direction) plus its Bug sub-tasks,
// read through one batch. Any hole rejects, so the review is never made on a partial set.
async function parentCandidates(adapter, parentRaw) {
  const f = (parentRaw && parentRaw.fields) || {};
  if (!Array.isArray(f.issuelinks)) throw new Error('the parent issue returned no issue-link list');
  const subtasks = f.subtasks === undefined || f.subtasks === null ? [] : f.subtasks;
  if (!Array.isArray(subtasks)) throw new Error('the parent issue returned an invalid sub-task list');
  const keys = [];
  const add = (issue) => {
    const type = issue && issue.fields && issue.fields.issuetype && issue.fields.issuetype.name;
    if (type !== 'Bug') return;
    if (!issue.key) throw new Error('a linked Bug came back without a key');
    if (!keys.includes(issue.key)) keys.push(issue.key);
  };
  for (const link of f.issuelinks) { add(link && link.inwardIssue); add(link && link.outwardIssue); }
  for (const sub of subtasks) add(sub);
  if (!keys.length) return [];

  const batch = await adapter.getWorkItems(keys, { fields: CANDIDATE_FIELDS });
  const absent = ((batch && batch.missing) || []).concat(((batch && batch.moved) || []).map((m) => m.key || m.id));
  if (absent.length) throw new Error(`the batch read omitted or moved issue${absent.length === 1 ? '' : 's'} ${absent.join(', ')}`);
  const items = (batch && batch.items) || [];
  if (items.length !== keys.length) throw new Error('the batch read returned an incomplete candidate set');
  const out = [];
  keys.forEach((key, i) => {
    const item = items[i];
    const type = item && item.fields && item.fields.issuetype && item.fields.issuetype.name;
    if (!item || item.key !== key || !type) throw new Error(`linked Bug ${key} returned an invalid response`);
    if (type === 'Bug') out.push(candidateOf(adapter, item, key));
  });
  return out;
}

// Project-wide recall: Bugs under OTHER stories, from the local mirror (bug-cache.js) brought up
// to date by a JQL delta. A sync that cannot complete rejects, and the spine fails the check
// closed; an incomplete answer carries the window advice on the error as `agentHint`.
async function projectCandidates(cwd, adapter, { refresh = false, excludeIds = [] } = {}) {
  try {
    const synced = await bugCache.sync(cwd, adapter, {
      toEntry: (issue) => candidateOf(adapter, issue, issue.key),
      refresh,
    });
    const taken = new Set(excludeIds.map((id) => String(id).toUpperCase()));
    return synced.bugs
      .filter((bug) => !taken.has(String(bug.id).toUpperCase()))
      .map((bug) => {
        const { changedDate, parentId, ...rest } = bug;
        return {
          ...rest, type: 'Bug',
          ...(!rest.url && webUrlOf(adapter, bug.id) ? { url: webUrlOf(adapter, bug.id) } : {}),
          source: 'project', parentId: parentId || null,
        };
      });
  } catch (e) {
    if (e && typeof e === 'object' && e.incomplete) e.agentHint = '. Lower jira.bugCacheDays to shrink the window (0 turns the project-wide mirror off)';
    throw e;
  }
}

async function duplicateCandidates(adapter, ids) {
  const results = [];
  for (const id of ids || []) {
    try {
      const wi = await adapter.getWorkItem(id, { fields: CANDIDATE_FIELDS });
      results.push(candidateOf(adapter, wi, id));
    } catch (e) {
      results.push({ id, detailsUnavailable: failureMessage(e) });
    }
  }
  return results;
}

// ── shapes the agent sees ────────────────────────────────────────────────────────────────────
function allowedOf(fieldMap, ref) {
  const meta = fieldMap[ref];
  return meta && Array.isArray(meta.allowedValues) ? [...meta.allowedValues] : [];
}

function publicContext(runtime) {
  const cfg = runtime.adapter.config;
  const fields = runtime.fields || {};
  const severityId = fields.severityFieldId || null;
  const linkTypes = Array.isArray(fields.linkTypes) ? fields.linkTypes : [];
  const assignees = [...cfg.assignees];
  const defaults = {
    ...(assignees.length === 1 ? { assignedTo: assignees[0] } : {}),
    ...(cfg.bugLinkType ? { linkType: cfg.bugLinkType } : {}),
    ...(cfg.environment ? { environment: cfg.environment } : {}),
  };
  const required = Object.entries(runtime.fieldMap).filter(([, meta]) => meta && meta.required).map(([ref]) => ref);
  const supplied = (ref) => AGENT_SUPPLIED.has(ref) || ref === severityId;
  return {
    template: runtime.template,
    ...(runtime.parent ? { parent: runtime.parent } : {}),
    defaults,
    choices: {
      assignedTo: assignees,
      priority: allowedOf(runtime.fieldMap, 'priority'),
      severity: severityId ? allowedOf(runtime.fieldMap, severityId) : [],
      environment: [],
      linkType: [...linkTypes],
    },
    requiredInputs: {
      assignedTo: {
        required: true, resolved: nonEmpty(defaults.assignedTo), needsUserInput: !nonEmpty(defaults.assignedTo), choices: [...assignees],
      },
      linkType: {
        required: true, resolved: nonEmpty(defaults.linkType), needsUserInput: !nonEmpty(defaults.linkType), choices: [...linkTypes],
      },
    },
    supported: {
      environment: Boolean(runtime.fieldMap.environment),
      severity: Boolean(severityId),
      bugCategory: false,
      valueArea: false,
    },
    processRequirements: {
      agentSupplied: required.filter(supplied).map((ref) => (ref === severityId ? 'severity' : fieldName(ref))),
      automatic: required.filter((ref) => AUTOMATIC.has(ref)).map(fieldName),
      unsupported: required.filter((ref) => !supplied(ref) && !AUTOMATIC.has(ref)).map(fieldName),
    },
    testPlan: { configured: false, supported: false, refused: ['testPlans', 'testRuns'] },
    metadata: {
      refreshed: runtime.cacheInfo ? runtime.cacheInfo.rebuilt : false,
      builtAt: runtime.cacheInfo ? runtime.cacheInfo.cache.builtAt : null,
    },
  };
}

// The shared scaffold minus the ADO-only keys, plus the link type; the test case is prefilled
// "none" (the agent tells the user once, it does not ask).
function intentScaffold(runtime) {
  const contract = RAW_INTENT_CONTRACT;
  const base = buildScaffoldSection(contract.scaffold);
  const template = {};
  for (const [key, value] of Object.entries(base)) {
    if (ADO_ONLY_INTENT_KEYS.includes(key)) continue;
    template[key] = value;
    if (key === contract.fields.parentStoryId) template.linkType = null;
  }
  const cfg = runtime && runtime.adapter && runtime.adapter.config;
  template[contract.fields.parentStoryId] = runtime && runtime.parent && cfg && runtime.parent.type === cfg.storyType
    ? runtime.parent.id : null;
  template[contract.evidence.field] = buildScaffoldSection(contract.evidence.scaffold);
  template[contract.duplicate.field] = buildScaffoldSection(contract.duplicate.scaffold);
  template[contract.testCase.field] = { action: contract.testCase.actions.skip };
  return template;
}

function normalizeIntent(intent, runtime) {
  const blocked = [];
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) {
    return { blocked: [{ reason: 'invalid-input', message: 'intent must be a JSON object' }] };
  }
  const fields = RAW_INTENT_CONTRACT.fields;
  for (const key of RAW_INTENT_CONTRACT.requiredScalars) {
    if (!nonEmpty(intent[key])) missing(blocked, key, `${key} is required`);
  }
  if (!Array.isArray(intent[fields.steps]) || intent[fields.steps].length === 0 || intent[fields.steps].some((s) => !nonEmpty(s))) {
    missing(blocked, fields.steps, `${fields.steps} must be a non-empty array of meaningful reproduction steps`);
  }
  const parentStoryId = parseParentRef(intent[fields.parentStoryId]);
  if (!parentStoryId) missing(blocked, fields.parentStoryId, 'a valid parent story key is required and is never inferred');
  for (const key of ADO_ONLY_INTENT_KEYS) {
    if (nonEmpty(intent[key])) blocked.push({ reason: 'not-on-this-tracker', field: key, message: `${key} does not exist on this tracker; remove it rather than have it dropped` });
  }
  const rawTest = intent[RAW_INTENT_CONTRACT.testCase.field] || {};
  for (const key of ADO_ONLY_TEST_KEYS) {
    if (rawTest[key] !== undefined && rawTest[key] !== null && rawTest[key] !== false && rawTest[key] !== '') {
      blocked.push({ reason: 'not-on-this-tracker', field: `testCase.${key}`, message: `testCase.${key} does not exist on this tracker; ${TEST_GAP}` });
    }
  }

  // A field this project's Bug screen requires that neither the intent nor Jira itself supplies
  // cannot be filled: asking for it blind would fail at the create, so it blocks here.
  const severityId = (runtime.fields && runtime.fields.severityFieldId) || null;
  for (const [ref, meta] of Object.entries(runtime.fieldMap || {})) {
    if (!meta || !meta.required || AGENT_SUPPLIED.has(ref) || AUTOMATIC.has(ref) || ref === severityId) continue;
    blocked.push({
      reason: 'unsupported-required-field', field: fieldName(ref),
      message: `this project's Bug screen requires ${fieldName(ref)}, which the filing flow cannot supply; make it optional on the Bug screen`,
    });
  }

  const cfg = runtime.adapter.config;
  const assignedTo = nonEmpty(intent[fields.assignedTo])
    ? String(intent[fields.assignedTo]).trim()
    : (cfg.assignees.length === 1 ? cfg.assignees[0] : null);
  if (!assignedTo) {
    missing(blocked, fields.assignedTo, 'choose an assignee; no assignee is inferred', cfg.assignees.length ? { options: [...cfg.assignees] } : {});
  }
  const evidence = normalizeEvidence(intent, blocked, runtime.adapter.cwd);
  const environment = nonEmpty(intent[fields.environment]) ? intent[fields.environment] : (cfg.environment || null);
  const linkType = nonEmpty(intent.linkType) ? String(intent.linkType).trim() : (cfg.bugLinkType || null);
  const duplicate = intent[RAW_INTENT_CONTRACT.duplicate.field];
  const [allowDuplicateField] = RAW_INTENT_CONTRACT.duplicate.scaffold.falseFlags;

  const bugSpec = {
    title: nonEmpty(intent[fields.title]) ? String(intent[fields.title]).trim() : null,
    severity: intent[fields.severity],
    priority: intent[fields.priority],
    parentStoryId,
    assignedTo,
    summary: intent[fields.summary],
    steps: Array.isArray(intent[fields.steps]) ? intent[fields.steps] : [],
    expected: intent[fields.expected],
    actual: intent[fields.actual],
    ...(environment ? { environment } : {}),
    ...(nonEmpty(intent[fields.testConfiguration]) ? { testConfig: intent[fields.testConfiguration] } : {}),
    ...(nonEmpty(intent[fields.observedAt]) ? { timestamp: intent[fields.observedAt] } : {}),
    ...(linkType ? { linkType } : {}),
    attachments: evidence.attach,
  };
  return {
    blocked, bugSpec, evidence,
    testCase: { action: RAW_INTENT_CONTRACT.testCase.actions.skip },
    classificationReason: intent[fields.classificationReason],
    flags: {
      allowDuplicate: Boolean(duplicate && duplicate[allowDuplicateField] === true),
      noScreenshots: evidence.waiveScreenshots,
      force: evidence.allowInvalid,
    },
  };
}

function sanitizeBlock(block) {
  const out = {
    reason: block.reason || 'blocked',
    ...(typeof block.field === 'string' && block.field ? { field: fieldName(block.field) } : {}),
    ...(block.value !== undefined ? { value: block.value } : {}),
    ...(Array.isArray(block.options) ? { options: block.options } : (Array.isArray(block.allowedValues) ? { options: block.allowedValues } : {})),
    ...(Array.isArray(block.ids) ? { candidateIds: block.ids } : {}),
    ...(block.serverMessage ? { serverMessage: sanitize(block.serverMessage) } : {}),
    message: sanitize(block.message || block.serverMessage || 'validation blocked the filing'),
  };
  if (Array.isArray(block.files)) out.files = block.files;
  return out;
}

// ── write plan and ledger, in the order create -> attach xN -> link ─────────────────────────
function semanticBugPlan(plan, bugSpec) {
  let attach = 0;
  return (plan || []).map((entry) => {
    if (entry.step === 'create-bug') return { scope: 'bug', step: 'create-bug', effect: `Create Bug “${bugSpec.title}”` };
    if (entry.step === 'upload-attachment') {
      const file = bugSpec.attachments[attach++] || entry.file;
      return { scope: 'bug', step: 'upload-attachment', effect: `Attach evidence ${path.basename(file)} to the new Bug`, file };
    }
    return { scope: 'bug', step: 'link-story', effect: `Link the Bug to story ${bugSpec.parentStoryId} (${bugSpec.linkType})` };
  });
}

function semanticBugLedger(ledger, bugSpec) {
  const planned = semanticBugPlan((ledger || []).map((entry) => ({ step: entry.step })), bugSpec);
  return (ledger || []).map((entry, index) => ({
    ...(planned[index] || { scope: 'bug', step: entry.step, effect: entry.step }),
    status: entry.status,
    ...(entry.id !== undefined ? { id: entry.id } : {}),
    ...(agentUrl(entry.url) ? { url: agentUrl(entry.url) } : {}),
    ...(entry.reason ? { reason: sanitize(entry.reason) } : {}),
  }));
}

function approvalBug(normalized, runtime, bugOut) {
  const spec = normalized.bugSpec;
  const validation = (bugOut && bugOut.validation) || {};
  const severity = validation.severity && validation.severity.omitted
    ? { omitted: true, note: validation.severity.note }
    : spec.severity;
  return {
    title: spec.title,
    parent: runtime.parent,
    severity,
    priority: spec.priority,
    classificationReason: normalized.classificationReason,
    assignedTo: spec.assignedTo,
    ...(validation.assigneeAccountId ? { assigneeAccountId: validation.assigneeAccountId } : {}),
    summary: spec.summary,
    steps: spec.steps,
    expected: spec.expected,
    actual: spec.actual,
    ...(spec.environment ? { environment: spec.environment } : {}),
    linkType: validation.linkType || spec.linkType || null,
    testConfiguration: spec.testConfig || 'Windows 11 / Chrome',
    ...(spec.timestamp ? { observedAt: spec.timestamp } : {}),
    template: runtime.template,
  };
}

function approvalExtra(bugOut) {
  const validation = (bugOut && bugOut.validation) || {};
  return { validation: { validateOnly: validation.validateOnly || 'unsupported-on-jira' } };
}

// ── test cases: none on Jira ─────────────────────────────────────────────────────────────────
// A test-case action other than none is refused before any request, naming the capability flags.
function screenTestCase(intent) {
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return null;
  const raw = intent[RAW_INTENT_CONTRACT.testCase.field];
  const action = raw && typeof raw === 'object' ? raw.action : undefined;
  if (action === undefined || action === null || action === 'skip' || action === 'none') return null;
  return [{
    reason: 'capability-unsupported', field: 'testCase.action', flags: ['testPlans', 'testRuns'], message: TEST_GAP,
  }];
}

module.exports = {
  provider: 'jira',
  kinds: { plan: 'agentex.jira-bug-plan', review: 'agentex.jira-bug-duplicate-review', planName: 'Jira bug plan' },
  parentLabel: 'story key',
  sanitize,
  failureMessage,
  operationName,
  resultMessage,
  agentUrl,
  fieldName,
  parseParentRef,
  sameRef,
  readFields,
  readTemplate,
  readParent,
  beforeDiscovery,
  createBug: (args, ctx) => createBug.run(args, ctx),
  parentCandidates,
  projectCandidates,
  duplicateCandidates,
  publicContext,
  intentScaffold,
  normalizeIntent,
  sanitizeBlock,
  semanticBugPlan,
  semanticBugLedger,
  approvalBug,
  approvalExtra,
  testCase: {
    screen: screenTestCase,
    blockedOptions: async () => {},
    prepare: async () => ({ summary: { action: 'skip', reason: 'testPlans: false' }, plan: [] }),
    preflight: async () => null,
    execute: async () => null,
  },
};
