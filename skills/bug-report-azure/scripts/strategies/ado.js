'use strict';
// strategies/ado.js — the Azure DevOps bug-filing strategy: every piece of bug-report.js that
// knows Azure (System.* field references, 'User Story' parents, Hierarchy relations, WIQL
// mirror, test plans, the "[Azure request]" sanitizer) moved here verbatim, behind the
// BugFilingStrategy contract documented in strategies/index.js. The ADO output of
// bug-report.js is pinned byte for byte by bug-report.golden.test.js.
const path = require('node:path');

const TRACKER_LIB = path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker');
const { TrackerError } = require(path.join(TRACKER_LIB, 'index.js'));
const fieldCache = require(path.join(TRACKER_LIB, 'cache.js'));
const createBug = require('../create-bug.js');
const bugCache = require('../bug-cache.js');
const testplan = require(path.join(__dirname, '..', '..', '..', 'test-design', 'scripts', 'testplan.js'));
const {
  RAW_INTENT_CONTRACT, buildScaffoldSection, nonEmpty, positiveId, missing, normalizeEvidence,
  semanticCreated, notAttempted,
} = require('../intent-contract.js');

const ARTIFACT_KIND = 'agentex.azure-bug-plan';
const DUPLICATE_REVIEW_KIND = 'agentex.azure-bug-duplicate-review';
const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';
const FIELD_REFS = createBug.FIELD_REFS;
const DUPLICATE_CANDIDATE_FIELDS = Object.freeze([
  'System.Id',
  FIELD_REFS.workItemType,
  FIELD_REFS.title,
  FIELD_REFS.state,
  FIELD_REFS.reproSteps,
]);
const DUPLICATE_FALLBACK_CONCURRENCY = 8;


const FIELD_NAMES = Object.freeze({
  [FIELD_REFS.workItemType]: 'work item type',
  [FIELD_REFS.title]: 'title',
  [FIELD_REFS.state]: 'state',
  [FIELD_REFS.areaPath]: 'area',
  [FIELD_REFS.iterationPath]: 'iteration',
  [FIELD_REFS.assignedTo]: 'assignee',
  [FIELD_REFS.priority]: 'priority',
  [FIELD_REFS.severity]: 'severity',
  [FIELD_REFS.valueArea]: 'value area',
  [FIELD_REFS.environment]: 'environment',
  [FIELD_REFS.bugCategory]: 'bug category',
  [FIELD_REFS.reproSteps]: 'reproduction details',
});

const OPERATION_NAMES = Object.freeze({
  getWorkItem: 'work-item lookup',
  getWorkItems: 'batch work-item lookup',
  listFields: 'field metadata lookup',
  findByTitle: 'duplicate check',
  query: 'duplicate search',
  createWorkItem: 'work-item creation',
  updateWorkItem: 'work-item update',
  uploadAttachment: 'evidence upload',
  listSuites: 'test-suite lookup',
  listSuiteCases: 'test-case lookup',
  getPoint: 'test-point lookup',
  createRun: 'test-run creation',
  listRunResults: 'test-result lookup',
  updateRunResults: 'test-result update',
  updateRun: 'test-run update',
  addCaseToSuite: 'test-suite update',
});

const AGENT_REQUIRED = new Set([
  FIELD_REFS.title,
  FIELD_REFS.assignedTo,
  FIELD_REFS.priority,
  FIELD_REFS.severity,
  FIELD_REFS.environment,
  FIELD_REFS.bugCategory,
  FIELD_REFS.reproSteps,
]);

const AUTOMATIC_FIELDS = new Set([
  FIELD_REFS.workItemType,
  FIELD_REFS.areaPath,
  FIELD_REFS.iterationPath,
  FIELD_REFS.valueArea,
]);

function scalar(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'object') {
    return value.uniqueName || value.mailAddress || value.displayName || value.name || null;
  }
  return value;
}

function fieldName(ref) {
  if (FIELD_NAMES[ref]) return FIELD_NAMES[ref];
  const tail = String(ref).split('.').pop();
  return tail.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

function safeAgentText(value, fallback = 'operation failed') {
  let message = nonEmpty(value) ? String(value) : fallback;
  for (const [ref, name] of Object.entries(FIELD_NAMES)) message = message.split(ref).join(name);
  for (const [operation, name] of Object.entries(OPERATION_NAMES)) message = message.split(operation).join(name);
  return message
    .replace(/https?:\/\/[^\s)'"<>]+/gi, '[Azure request]')
    .replace(/\b_apis\/[^\s)'"<>]+/gi, 'Azure request')
    .replace(/\s*\(\[Azure request\]\)/g, '')
    .replace(/\b(?:System|Custom|Microsoft\.VSTS)(?:\.[A-Za-z0-9_-]+)+\b/g, 'project field')
    .replace(/\bjson[- ]?patch\b/gi, 'field update');
}

function operationName(value) {
  return OPERATION_NAMES[value] || safeAgentText(value || 'Azure operation');
}

function safeFailureMessage(error) {
  if (!error) return 'operation failed without a result';
  if (nonEmpty(error.serverMessage)) return safeAgentText(error.serverMessage);
  const operation = error.op || error.operation;
  if (operation) return `${operationName(operation)} failed${error.status ? ` (HTTP ${error.status})` : ''}`;
  return safeAgentText(error.message);
}

function agentUrl(value) {
  if (!nonEmpty(value) || /\/_apis(?:\/|\?|$)/i.test(String(value))) return null;
  return String(value);
}

function workItemUrl(wi) {
  return wi && wi._links && wi._links.html && wi._links.html.href
    ? wi._links.html.href
    : null;
}

function workItemSummary(wi, fallbackId) {
  const fields = (wi && wi.fields) || {};
  return {
    id: (wi && wi.id) || positiveId(fallbackId) || fallbackId,
    type: fields[FIELD_REFS.workItemType] || null,
    title: fields[FIELD_REFS.title] || null,
    state: fields[FIELD_REFS.state] || null,
    ...(workItemUrl(wi) ? { url: workItemUrl(wi) } : {}),
  };
}

function templateDefaults(fields) {
  const pick = (name) => scalar(fields && fields[FIELD_REFS[name]]);
  return {
    ...(nonEmpty(pick('environment')) ? { environment: pick('environment') } : {}),
    ...(nonEmpty(pick('bugCategory')) ? { bugCategory: pick('bugCategory') } : {}),
    ...(nonEmpty(pick('valueArea')) ? { valueArea: pick('valueArea') } : {}),
  };
}

function allowed(fieldMap, ref) {
  const meta = fieldMap[ref];
  return meta && Array.isArray(meta.allowedValues) ? [...meta.allowedValues] : [];
}

// The template's defaults and the parent's fields are read from what the spine kept on the
// runtime (templateFields, parentRaw) — the spine itself knows neither.
function templateDefaultsOf(runtime) {
  return templateDefaults(runtime.templateFields);
}

function parentFieldsOf(runtime) {
  return (runtime.parentRaw && runtime.parentRaw.fields) || {};
}

function publicContext(runtime) {
  const cfg = runtime.adapter.config;
  const assignedToChoices = [...cfg.assignees];
  const mergedDefaults = {
    ...(cfg.assignees.length === 1 ? { assignedTo: cfg.assignees[0] } : {}),
    ...(cfg.environment || templateDefaultsOf(runtime).environment
      ? { environment: cfg.environment || templateDefaultsOf(runtime).environment }
      : {}),
    ...(cfg.bugCategory || templateDefaultsOf(runtime).bugCategory
      ? { bugCategory: cfg.bugCategory || templateDefaultsOf(runtime).bugCategory }
      : {}),
    ...(cfg.valueArea || templateDefaultsOf(runtime).valueArea
      ? { valueArea: cfg.valueArea || templateDefaultsOf(runtime).valueArea }
      : {}),
  };

  const requiredRefs = Object.entries(runtime.fieldMap)
    .filter(([, meta]) => meta && meta.required)
    .map(([ref]) => ref);
  const agentRequired = requiredRefs.filter((ref) => AGENT_REQUIRED.has(ref)).map(fieldName);
  const automatic = requiredRefs.filter((ref) => AUTOMATIC_FIELDS.has(ref)).map(fieldName);
  const unsupported = requiredRefs
    .filter((ref) => !AGENT_REQUIRED.has(ref) && !AUTOMATIC_FIELDS.has(ref))
    .map(fieldName);

  return {
    template: runtime.template,
    ...(runtime.parent ? { parent: runtime.parent } : {}),
    defaults: mergedDefaults,
    choices: {
      assignedTo: assignedToChoices,
      severity: allowed(runtime.fieldMap, FIELD_REFS.severity),
      priority: allowed(runtime.fieldMap, FIELD_REFS.priority),
      environment: allowed(runtime.fieldMap, FIELD_REFS.environment),
      bugCategory: allowed(runtime.fieldMap, FIELD_REFS.bugCategory),
    },
    requiredInputs: {
      assignedTo: {
        required: true,
        resolved: nonEmpty(mergedDefaults.assignedTo),
        needsUserInput: !nonEmpty(mergedDefaults.assignedTo),
        choices: [...assignedToChoices],
      },
    },
    supported: {
      environment: Boolean(runtime.fieldMap[FIELD_REFS.environment]),
      bugCategory: Boolean(runtime.fieldMap[FIELD_REFS.bugCategory]),
      valueArea: Boolean(runtime.fieldMap[FIELD_REFS.valueArea]),
    },
    processRequirements: {
      agentSupplied: agentRequired,
      automatic,
      unsupported,
    },
    testPlan: cfg.testPlanId ? { configured: true, id: cfg.testPlanId } : { configured: false },
    metadata: { refreshed: runtime.cacheInfo.rebuilt, builtAt: runtime.cacheInfo.cache.builtAt },
  };
}

function buildIntentTemplate(runtime) {
  const contract = RAW_INTENT_CONTRACT;
  const fields = contract.fields;
  const parentStoryId = runtime && runtime.parent && runtime.parent.type === 'User Story'
    ? positiveId(runtime.parent.id)
    : null;
  const template = buildScaffoldSection(contract.scaffold);
  template[fields.parentStoryId] = parentStoryId;
  template[contract.evidence.field] = buildScaffoldSection(contract.evidence.scaffold);
  template[contract.duplicate.field] = buildScaffoldSection(contract.duplicate.scaffold);
  template[contract.testCase.field] = buildScaffoldSection(contract.testCase.scaffold);
  return template;
}

// Only a WIQL result-cap rejection (VS402337, 20,000 items) gets the scope advice; a 503
// or a config error must not point the user at the wrong fix.
function wiqlCapHint(error) {
  const text = `${(error && error.serverMessage) || ''} ${(error && error.message) || ''}`;
  return /VS402337|20,?000/.test(text)
    ? '. The project is over WIQL\'s 20,000-result cap: narrow azure.areaPath or lower azure.bugCacheDays (0 turns the project-wide mirror off)'
    : '';
}

// A mirrored Bug as a review candidate. `source: 'project'` marks it as found outside
// the selected parent; parentId says which story it hangs under.
function projectCandidate(adapter, bug) {
  const { changedDate, parentId, ...rest } = bug;
  return {
    ...rest,
    type: 'Bug',
    ...(!rest.url && typeof adapter.webUrl === 'function' ? { url: adapter.webUrl(bug.id) } : {}),
    source: 'project',
    parentId: parentId || null,
  };
}

function normalizeTestAction(intent, cfg, blocked) {
  const contract = RAW_INTENT_CONTRACT.testCase;
  const fields = contract.fields;
  const actions = contract.actions;
  const [planIdField] = contract.common.requiredIds;
  const raw = intent[contract.field] || {};
  const action = contract.aliases[raw[fields.action]];
  if (!action) {
    missing(blocked, `${contract.field}.${fields.action}`, 'choose skip, fail-existing, or create-new; this action is never inferred');
    return { action: null };
  }
  if (action === actions.skip) return { action };

  const planId = positiveId(raw[planIdField] || cfg.testPlanId);
  if (!planId) missing(blocked, `${contract.field}.${planIdField}`, 'the chosen test-case action needs a configured or explicit test plan id');
  if (action === actions.failExisting) {
    const branch = contract.branches[actions.failExisting];
    const [testCaseIdField] = branch.requiredIds;
    const [commentField, runNameField] = branch.optionalText;
    const testCaseId = positiveId(raw[testCaseIdField]);
    if (!testCaseId) missing(blocked, `${contract.field}.${testCaseIdField}`, 'fail-existing needs the existing Test Case id');
    return {
      action, planId, testCaseId,
      ...(nonEmpty(raw[commentField]) ? { comment: String(raw[commentField]) } : {}),
      ...(nonEmpty(raw[runNameField]) ? { runName: String(raw[runNameField]) } : {}),
    };
  }

  const branch = contract.branches[actions.createNew];
  const [suiteIdField] = branch.requiredIds;
  const [titleField] = branch.requiredText;
  const [allowDuplicateField] = branch.falseFlags;
  const suiteId = positiveId(raw[suiteIdField]);
  if (!suiteId) missing(blocked, `${contract.field}.${suiteIdField}`, 'create-new needs the destination suite id');
  if (!nonEmpty(raw[titleField])) missing(blocked, `${contract.field}.${titleField}`, 'create-new needs a Test Case title');
  return {
    action, planId, suiteId,
    title: nonEmpty(raw[titleField]) ? String(raw[titleField]).trim() : null,
    allowDuplicate: raw[allowDuplicateField] === true,
  };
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
  const parentStoryId = positiveId(intent[fields.parentStoryId]);
  if (!parentStoryId) missing(blocked, fields.parentStoryId, 'a valid parent User Story id is required and is never inferred');

  const cfg = runtime.adapter.config;
  const assignedTo = nonEmpty(intent[fields.assignedTo])
    ? String(intent[fields.assignedTo]).trim()
    : (cfg.assignees.length === 1 ? cfg.assignees[0] : null);
  if (!assignedTo) {
    missing(blocked, fields.assignedTo, 'choose an assignee; no assignee is inferred',
      cfg.assignees.length ? { options: [...cfg.assignees] } : {});
  }

  const evidence = normalizeEvidence(intent, blocked, runtime.adapter.cwd);
  const testCase = normalizeTestAction(intent, cfg, blocked);
  const defaults = templateDefaultsOf(runtime);
  const environment = nonEmpty(intent[fields.environment]) ? intent[fields.environment] : (cfg.environment || defaults.environment || null);
  const bugCategory = nonEmpty(intent[fields.bugCategory]) ? intent[fields.bugCategory] : (cfg.bugCategory || defaults.bugCategory || null);
  const valueArea = nonEmpty(intent[fields.valueArea]) ? intent[fields.valueArea] : (cfg.valueArea || defaults.valueArea || null);
  // A picklist this project's Bug requires, left empty by intent, config and template, is
  // asked for here with its real options, not discovered later as Azure's TF401320.
  for (const [key, ref, value] of [
    [fields.environment, FIELD_REFS.environment, environment],
    [fields.bugCategory, FIELD_REFS.bugCategory, bugCategory],
  ]) {
    const meta = runtime.fieldMap[ref];
    if (meta && meta.required && !nonEmpty(value)) {
      missing(blocked, key, `${key} is required on this project's Bug; choose one of the returned options`,
        Array.isArray(meta.allowedValues) ? { options: [...meta.allowedValues] } : {});
    }
  }
  const areaPath = cfg.areaPath || parentFieldsOf(runtime)[FIELD_REFS.areaPath] || null;
  const iterationPath = cfg.iterationPath || parentFieldsOf(runtime)[FIELD_REFS.iterationPath] || null;
  const duplicateContract = RAW_INTENT_CONTRACT.duplicate;
  const [allowDuplicateField] = duplicateContract.scaffold.falseFlags;
  const duplicate = intent[duplicateContract.field];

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
    ...(bugCategory ? { bugCategory } : {}),
    ...(valueArea ? { valueArea } : {}),
    ...(areaPath ? { areaPath } : {}),
    ...(iterationPath ? { iterationPath } : {}),
    ...(nonEmpty(intent[fields.testConfiguration]) ? { testConfig: intent[fields.testConfiguration] } : {}),
    ...(nonEmpty(intent[fields.observedAt]) ? { timestamp: intent[fields.observedAt] } : {}),
    attachments: evidence.attach,
  };
  return {
    blocked,
    bugSpec,
    evidence,
    testCase,
    classificationReason: intent[fields.classificationReason],
    flags: {
      allowDuplicate: Boolean(duplicate && duplicate[allowDuplicateField] === true),
      noScreenshots: evidence.waiveScreenshots,
      force: evidence.allowInvalid,
    },
  };
}

function testArgs(action, { execute = false, bugId = '{new-bug-id}', refreshFields = false } = {}) {
  if (!action || action.action === 'skip') return null;
  if (action.action === 'fail-existing') {
    return [
      'fail', '--plan', String(action.planId), '--testcase', String(action.testCaseId), '--bug', String(bugId),
      ...(action.comment ? ['--comment', action.comment] : []),
      ...(action.runName ? ['--run-name', action.runName] : []),
      ...(execute ? ['--execute'] : []),
    ];
  }
  return [
    'create-case', '--plan', String(action.planId), '--suite', String(action.suiteId), '--title', action.title,
    ...(action.allowDuplicate ? ['--allow-duplicate'] : []),
    ...(refreshFields ? ['--refresh-fields'] : []),
    ...(execute ? ['--execute'] : []),
  ];
}

function stripHtml(value) {
  if (!nonEmpty(value)) return null;
  const text = String(value)
    .replace(/<br\s*\/?\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function compactCandidate(wi, fallbackId) {
  const summary = workItemSummary(wi, fallbackId);
  const repro = stripHtml(wi && wi.fields && wi.fields[FIELD_REFS.reproSteps]);
  return { ...summary, ...(repro ? { reproductionSummary: repro } : {}) };
}

function directChildIds(parentWorkItem) {
  const relations = parentWorkItem && parentWorkItem.relations;
  if (relations === undefined || relations === null) return [];
  if (!Array.isArray(relations)) throw new Error('expanded parent returned invalid relations');

  const ids = [];
  const seen = new Set();
  for (const relation of relations) {
    if (!relation || relation.rel !== CHILD_LINK) continue;
    const match = String(relation.url || '').match(/\/(\d+)\/?(?:[?#].*)?$/);
    const id = match && positiveId(match[1]);
    if (!id) throw new Error('parent has a direct child relation without a valid work-item id');
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

async function parentBugCandidates(adapter, parentWorkItem) {
  const ids = directChildIds(parentWorkItem);
  if (!ids.length) return [];

  let workItems;
  if (typeof adapter.getWorkItems !== 'function') {
    workItems = await getWorkItemsBounded(adapter, ids);
  } else {
    try {
      const batch = await adapter.getWorkItems(ids, { fields: DUPLICATE_CANDIDATE_FIELDS });
      // The shared batch read omits unknown ids and lists them under `missing`.
      // A candidate set with a hole is not authoritative: fail closed.
      const missing = (batch && batch.missing) || [];
      if (missing.length) {
        throw new Error(`batch response omitted work item${missing.length === 1 ? '' : 's'} ${missing.map((id) => `#${id}`).join(', ')}`);
      }
      workItems = batch && batch.items;
      assertBatchCandidateProjection(ids, workItems);
    } catch (error) {
      if (!batchFallbackAllowed(error)) throw error;
      workItems = await getWorkItemsBounded(adapter, ids);
    }
  }

  const results = [];
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index];
    const wi = workItems[index];
    const returnedId = positiveId(wi && wi.id);
    const fields = wi && wi.fields;
    const type = fields && fields[FIELD_REFS.workItemType];
    if (!returnedId || returnedId !== id || !nonEmpty(type)) {
      throw new Error(`direct child #${id} returned an invalid work-item response`);
    }
    if (type === 'Bug') {
      const candidate = compactCandidate(wi, id);
      // A projected batch item carries no _links; the adapter owns the web URL.
      if (!candidate.url && typeof adapter.webUrl === 'function') candidate.url = adapter.webUrl(id);
      results.push(candidate);
    }
  }
  return results;
}

function batchFallbackAllowed(error) {
  if (error && error.batchProjectionUnavailable === true) return true;
  if (!(error instanceof TrackerError) || error.op !== 'getWorkItems') return false;
  if (error.status === 404 || error.status === 405 || error.status === 501) return true;

  const detail = `${error.serverMessage || ''} ${error.body || ''}`;
  if (error.status !== 400) return false;
  const foldedDetail = detail.toLowerCase();
  return DUPLICATE_CANDIDATE_FIELDS.some((field) => foldedDetail.includes(field.toLowerCase())) &&
    /(?:invalid|not found|unavailable|unsupported|not supported|does not exist)/i.test(detail);
}

function assertBatchCandidateProjection(ids, workItems) {
  if (!Array.isArray(workItems) || workItems.length !== ids.length) {
    throw new Error('batch work-item lookup returned an invalid candidate set');
  }
  // ReproSteps may be absent when unset; Azure's batch contract omits such
  // projected values. The other projected system fields exist on every item.
  const requiredFields = DUPLICATE_CANDIDATE_FIELDS
    .filter((field) => field !== FIELD_REFS.reproSteps);
  for (let index = 0; index < ids.length; index++) {
    const item = workItems[index];
    const fields = item && item.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new Error(`direct child #${ids[index]} returned an invalid batch field projection`);
    }
    const missing = requiredFields.filter((field) =>
      !Object.prototype.hasOwnProperty.call(fields, field));
    if (missing.length) {
      const error = new Error(
        `batch work-item lookup could not return required candidate fields for child #${ids[index]}`,
      );
      error.batchProjectionUnavailable = true;
      throw error;
    }
    if (positiveId(fields['System.Id']) !== ids[index]) {
      throw new Error(`direct child #${ids[index]} returned a mismatched projected work-item id`);
    }
  }
}

async function getWorkItemsBounded(adapter, ids) {
  const results = new Array(ids.length);
  let nextIndex = 0;
  let stopped = false;
  let firstError = null;

  async function worker() {
    while (!stopped) {
      const index = nextIndex++;
      if (index >= ids.length) return;
      try {
        results[index] = await adapter.getWorkItem(ids[index]);
      } catch (error) {
        if (!firstError) firstError = error;
        stopped = true;
      }
    }
  }

  const workerCount = Math.min(DUPLICATE_FALLBACK_CONCURRENCY, ids.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (firstError) throw firstError;
  return results;
}

async function duplicateCandidates(adapter, ids) {
  const results = [];
  for (const id of ids || []) {
    try {
      const wi = await adapter.getWorkItem(id);
      results.push(compactCandidate(wi, id));
    } catch (e) {
      results.push({ id, detailsUnavailable: safeFailureMessage(e) });
    }
  }
  return results;
}

function sanitizeBlock(block) {
  let message = safeAgentText(block.message || block.serverMessage || 'validation blocked the filing');
  if (block.field && block.reason === 'invalid-value') {
    message = `${fieldName(block.field)} value ${JSON.stringify(block.value)} is not allowed; choose one of the returned options`;
  } else if (block.field && block.reason === 'field-not-on-type') {
    message = `this project's Bug type does not support ${fieldName(block.field)}; omit it for this filing`;
  } else if (block.reason === 'server-rejected-create') {
    message = block.serverMessage
      ? `Azure rejected the validated Bug fields: ${safeAgentText(block.serverMessage)}`
      : 'Azure rejected the validated Bug fields; nothing was written';
  }
  const out = {
    reason: block.reason || 'blocked',
    ...(block.field ? { field: fieldName(block.field) } : {}),
    ...(block.value !== undefined ? { value: block.value } : {}),
    ...(Array.isArray(block.allowedValues) ? { options: block.allowedValues } : {}),
    ...(Array.isArray(block.ids) ? { candidateIds: block.ids } : {}),
    ...(block.serverMessage ? { serverMessage: safeAgentText(block.serverMessage) } : {}),
    message,
  };
  if (Array.isArray(block.fields)) {
    out.fields = block.fields.map((f) => ({
      name: fieldName(f.field),
      ...(Array.isArray(f.allowedValues) ? { options: f.allowedValues } : {}),
    }));
  }
  if (Array.isArray(block.files)) out.files = block.files;
  return out;
}

function resultMessage(out) {
  if (!out) return 'operation failed without a result';
  if (Array.isArray(out.blocked) && out.blocked.length) {
    return out.blocked.map((b) => safeAgentText(b.serverMessage || b.message || b.reason)).join('; ');
  }
  return out.error && (out.error.serverMessage || out.error.message)
    ? safeFailureMessage(out.error)
    : 'operation failed';
}

function semanticBugPlan(plan, bugSpec) {
  let upload = 0;
  return (plan || []).map((entry) => {
    if (entry.step === 'upload-attachment') {
      const file = bugSpec.attachments[upload++] || entry.file;
      return { scope: 'bug', step: 'upload-evidence', effect: `Upload evidence ${path.basename(file)}`, file };
    }
    if (entry.step === 'create-bug') return { scope: 'bug', step: 'create-bug', effect: `Create Bug “${bugSpec.title}”` };
    if (entry.step === 'link-parent') return { scope: 'bug', step: 'link-parent', effect: `Make User Story #${bugSpec.parentStoryId} the Bug's parent` };
    return { scope: 'bug', step: 'set-reproduction-and-evidence', effect: 'Set reproduction details and attach the uploaded evidence' };
  });
}

function semanticTestPlan(plan, action) {
  if (!action || action.action === 'skip') return [];
  return (plan || []).map((entry) => {
    const effects = {
      'create-test-case': `Create Test Case “${action.title}”`,
      'add-to-suite': `Add the new Test Case to suite #${action.suiteId}`,
      'create-run': `Create a test run for Test Case #${action.testCaseId}`,
      'record-failed-result': `Record Test Case #${action.testCaseId} as Failed and associate the new Bug`,
      'complete-run': 'Complete the test run',
      'link-tested-by': `Link Test Case #${action.testCaseId} to the new Bug`,
    };
    return { scope: 'test-case', step: entry.step, effect: effects[entry.step] || entry.step };
  });
}

function semanticBugLedger(ledger, bugSpec) {
  const planned = semanticBugPlan((ledger || []).map((entry) => ({ step: entry.step })), bugSpec);
  return (ledger || []).map((entry, index) => ({
    ...(planned[index] || { scope: 'bug', step: entry.step, effect: entry.step }),
    status: entry.status,
    ...(entry.id !== undefined ? { id: entry.id } : {}),
    ...(agentUrl(entry.url) ? { url: agentUrl(entry.url) } : {}),
    ...(entry.reason ? { reason: safeAgentText(entry.reason) } : {}),
  }));
}

function semanticTestLedger(ledger, action) {
  const planned = semanticTestPlan((ledger || []).map((entry) => ({ step: entry.step })), action);
  return (ledger || []).map((entry, index) => ({
    ...(planned[index] || { scope: 'test-case', step: entry.step, effect: entry.step }),
    status: entry.status,
    ...(entry.id !== undefined ? { id: entry.id } : {}),
    ...(agentUrl(entry.url) ? { url: agentUrl(entry.url) } : {}),
    ...(entry.reason ? { reason: safeAgentText(entry.reason) } : {}),
  }));
}

function approvalBug(normalized, runtime) {
  const spec = normalized.bugSpec;
  return {
    title: spec.title,
    parent: runtime.parent,
    severity: spec.severity,
    priority: spec.priority,
    classificationReason: normalized.classificationReason,
    assignedTo: spec.assignedTo,
    summary: spec.summary,
    steps: spec.steps,
    expected: spec.expected,
    actual: spec.actual,
    ...(spec.environment ? { environment: spec.environment } : {}),
    ...(spec.bugCategory ? { bugCategory: spec.bugCategory } : {}),
    ...(spec.valueArea ? { valueArea: spec.valueArea } : {}),
    placement: { area: spec.areaPath || null, iteration: spec.iterationPath || null },
    testConfiguration: spec.testConfig || 'Windows 11 / Chrome',
    ...(spec.timestamp ? { observedAt: spec.timestamp } : {}),
    template: runtime.template,
  };
}

function sameRef(a, b) {
  const id = positiveId(a);
  return Boolean(id && id === positiveId(b));
}

// ── runtime reads (the provider half of bug-report.js's loadRuntime) ─────────────────────────
async function readFields(adapter, cwd, { refresh = false } = {}) {
  const cacheInfo = await fieldCache.ensure(cwd, adapter, { types: ['Bug'], refresh });
  const fieldMap = (cacheInfo.cache.types.Bug && cacheInfo.cache.types.Bug.fields) || {};
  return { cacheInfo, fieldMap, blocked: [] };
}

async function readTemplate(adapter) {
  const blocked = [];
  let template = { configured: false };
  let templateFields = {};
  if (adapter.config.templateBugId) {
    const id = positiveId(adapter.config.templateBugId);
    if (!id) {
      blocked.push({
        reason: 'invalid-template',
        message: 'the configured bug template id is not a positive integer',
      });
    } else {
      try {
        const wi = await adapter.getWorkItem(id, { expand: 'all' });
        templateFields = (wi && wi.fields) || {};
        template = { configured: true, ...workItemSummary(wi, id) };
        if (template.type !== 'Bug') {
          blocked.push({
            reason: 'template-not-a-bug',
            message: `configured template #${id} is a ${JSON.stringify(template.type || 'unknown type')}, not a Bug`,
          });
        }
      } catch (e) {
        blocked.push({
          reason: 'template-unavailable',
          message: `configured bug template #${id} could not be read: ${safeFailureMessage(e)}`,
        });
        template = { configured: true, id, unavailable: true };
      }
    }
  }
  return { template, templateFields, blocked };
}

async function readParent(adapter, parentStoryId) {
  const blocked = [];
  let parent = null;
  let parentRaw = null;
  const id = positiveId(parentStoryId);
  if (!id) {
    blocked.push({ reason: 'invalid-parent', message: 'parent story id must be a positive integer' });
  } else {
    try {
      const wi = await adapter.getWorkItem(id, { expand: 'all' });
      parentRaw = wi;
      parent = workItemSummary(wi, id);
      if (parent.type !== 'User Story') {
        blocked.push({
          reason: 'parent-not-a-user-story',
          message: `parent #${id} is a ${JSON.stringify(parent.type || 'unknown type')}, not a User Story`,
        });
      }
    } catch (e) {
      blocked.push({
        reason: 'parent-unavailable',
        message: `parent story #${id} could not be read: ${safeFailureMessage(e)}`,
      });
    }
  }
  return { parent, parentRaw, blocked };
}

// Project-wide recall: Bugs under OTHER stories, from the local mirror brought up to date by
// one delta read. A failed sync rejects (the spine fails the duplicate check closed); a WIQL
// result-cap rejection carries its scope advice on the error as `agentHint`.
async function projectCandidates(cwd, adapter, { refresh = false, excludeIds = [] } = {}) {
  try {
    const synced = await bugCache.sync(cwd, adapter, {
      toEntry: (wi) => compactCandidate(wi, wi && wi.id),
      refresh,
    });
    const parentIds = new Set(excludeIds.map((id) => positiveId(id)));
    return synced.bugs
      .filter((bug) => !parentIds.has(bug.id))
      .map((bug) => projectCandidate(adapter, bug));
  } catch (e) {
    if (e && typeof e === 'object') e.agentHint = wiqlCapHint(e);
    throw e;
  }
}

// ── test cases (testplan.js) ─────────────────────────────────────────────────────────────────
// Request-free refusal of an intent before anything is read: Azure has none.
function screenTestCase() {
  return null;
}

// A missing suite is answered with real runtime choices, not a config/API lesson.
async function blockedTestCaseOptions(normalized, opts) {
  const suiteBlock = normalized.blocked.find((b) => b.field === 'testCase.suiteId');
  if (suiteBlock && normalized.testCase && normalized.testCase.planId) {
    const suites = await testplan.run(['list-suites', '--plan', String(normalized.testCase.planId)], opts);
    if (suites.code === 0) suiteBlock.options = suites.out.suites;
  }
}

// The read-only validation of the chosen test action, run at prepare after the Bug dry run.
// Returns { stop: { code, out } } to refuse, or { summary, plan } (plan = semantic steps).
async function prepareTestCase({ normalized, runtime, opts, args, context, reviewReceipt }) {
  let testResult = null;
  let testCaseSummary = normalized.testCase;
  if (normalized.testCase.action === 'fail-existing') {
    const found = await testplan.run([
      'find-case', '--plan', String(normalized.testCase.planId), '--testcase', String(normalized.testCase.testCaseId),
    ], opts);
    if (found.code !== 0 || !found.out.point) {
      return { stop: {
        code: 2,
        out: {
          ok: false, mode: 'blocked',
          blocked: [{ reason: 'test-case-invalid', message: found.out.note || resultMessage(found.out) }],
          context, duplicateReview: reviewReceipt, nothingWritten: true,
        },
      } };
    }
    testCaseSummary = {
      ...normalized.testCase,
      testCase: found.out.testCase,
      suite: { id: found.out.point.suiteId, name: found.out.point.suiteName },
    };
  }
  if (normalized.testCase.action !== 'skip') {
    if (normalized.testCase.action === 'create-new') {
      const suites = await testplan.run(['list-suites', '--plan', String(normalized.testCase.planId)], opts);
      if (suites.code !== 0) {
        return { stop: {
          code: suites.code,
          out: {
            ok: false, mode: 'blocked',
            blocked: [{ reason: 'test-suite-validation', message: resultMessage(suites.out) }],
            context, duplicateReview: reviewReceipt, testCase: testCaseSummary, nothingWritten: true,
          },
        } };
      }
      const suite = suites.out.suites.find((item) => Number(item.id) === normalized.testCase.suiteId);
      if (!suite) {
        return { stop: {
          code: 2,
          out: {
            ok: false, mode: 'blocked',
            blocked: [{ reason: 'test-suite-not-found', message: `suite #${normalized.testCase.suiteId} is not in test plan #${normalized.testCase.planId}`, options: suites.out.suites }],
            context, duplicateReview: reviewReceipt, testCase: testCaseSummary, nothingWritten: true,
          },
        } };
      }
      testCaseSummary = { ...testCaseSummary, suite: { id: suite.id, name: suite.name } };
    }
    testResult = await testplan.run(
      testArgs(normalized.testCase, { refreshFields: Boolean(args['refresh-fields']) }), opts,
    );
    if (testResult.code !== 0) {
      const candidateIds = duplicateIds(testResult.out);
      const candidates = candidateIds.length
        ? await duplicateCandidates(runtime.adapter, candidateIds)
        : [];
      return { stop: {
        code: testResult.code,
        out: {
          ok: false, mode: 'blocked',
          blocked: (testResult.out.blocked || [{ reason: 'test-case-validation', message: resultMessage(testResult.out) }]).map(sanitizeBlock),
          ...(candidates.length ? { duplicateCandidates: candidates } : {}),
          context, duplicateReview: reviewReceipt, testCase: testCaseSummary, nothingWritten: true,
        },
      } };
    }
  }
  return {
    summary: testCaseSummary,
    plan: semanticTestPlan(testResult && testResult.out.plan, normalized.testCase),
  };
}

// Re-run the selected test action's read-only validation before any Bug write. This
// preserves the one approved dependency chain if a point/suite/title changed between prepare
// and execute. Returns null to proceed, or { code, out } to refuse.
async function preflightTestCase({ artifact, opts }) {
  if (artifact.testCase.action === 'fail-existing') {
    const found = await testplan.run([
      'find-case', '--plan', String(artifact.testCase.planId), '--testcase', String(artifact.testCase.testCaseId),
    ], opts);
    if (found.code !== 0 || !found.out.point) {
      return {
        code: 2,
        out: {
          ok: false, mode: 'blocked',
          blocked: [{ reason: 'test-case-invalid', message: found.out.note || resultMessage(found.out) }],
          nothingWritten: true,
        },
      };
    }
  } else if (artifact.testCase.action === 'create-new') {
    const suites = await testplan.run(['list-suites', '--plan', String(artifact.testCase.planId)], opts);
    const suite = suites.code === 0 && suites.out.suites.find((item) => Number(item.id) === artifact.testCase.suiteId);
    if (!suite) {
      return {
        code: 2,
        out: {
          ok: false, mode: 'blocked',
          blocked: [{ reason: 'test-suite-not-found', message: suites.code === 0
            ? `suite #${artifact.testCase.suiteId} is no longer in test plan #${artifact.testCase.planId}`
            : resultMessage(suites.out) }],
          nothingWritten: true,
        },
      };
    }
  }
  if (artifact.testCase.action !== 'skip') {
    const testPreflight = await testplan.run(testArgs(artifact.testCase), opts);
    if (testPreflight.code !== 0) {
      return {
        code: 2,
        out: {
          ok: false, mode: 'blocked',
          blocked: (testPreflight.out.blocked || [{ reason: 'test-case-validation', message: resultMessage(testPreflight.out) }]).map(sanitizeBlock),
          nothingWritten: true,
        },
      };
    }
  }
  return null;
}

// The test-case half of the write phase, after the Bug is created. Returns null when there is
// no test-case action (the spine reports the Bug alone), else the final { code, out }.
async function executeTestCase({ artifact, bugResult, bugLedger, opts }) {
  if (artifact.testCase.action === 'skip') return null;
  const testPlanned = artifact.approval.writePlan.filter((entry) => entry.scope === 'test-case');
  const bugId = bugResult.out.created && bugResult.out.created.bugId;
  const agentCreated = (value) => semanticCreated(value, agentUrl);
  const testResult = await testplan.run(
    testArgs(artifact.testCase, { execute: true, bugId }), opts,
  );
  if (testResult.code !== 0) {
    const testLedger = testResult.out.ledger
      ? semanticTestLedger(testResult.out.ledger, artifact.testCase)
      : notAttempted(testPlanned, resultMessage(testResult.out));
    return {
      code: 1,
      out: {
        ok: false, mode: 'executed', approvalId: artifact.approvalId,
        ledger: [...bugLedger, ...testLedger],
        created: {
          bug: agentCreated(bugResult.out.created),
          ...(testResult.out.created ? { testCase: agentCreated(testResult.out.created) } : {}),
          ...(testResult.out.run ? { run: agentCreated(testResult.out.run) } : {}),
          ...(testResult.out.resultId ? { resultId: testResult.out.resultId } : {}),
        },
        testCaseError: resultMessage(testResult.out),
      },
    };
  }

  return {
    code: 0,
    out: {
      ok: true, mode: 'executed', approvalId: artifact.approvalId,
      ledger: [...bugLedger, ...semanticTestLedger(testResult.out.ledger, artifact.testCase)],
      created: {
        bug: agentCreated(bugResult.out.created),
        ...(testResult.out.created ? { testCase: agentCreated(testResult.out.created) } : {}),
        ...(testResult.out.run ? { run: agentCreated(testResult.out.run) } : {}),
        ...(testResult.out.resultId ? { resultId: testResult.out.resultId } : {}),
      },
    },
  };
}

function duplicateIds(out) {
  const ids = out && out.validation && out.validation.duplicates;
  return Array.isArray(ids) ? ids : [];
}

module.exports = {
  provider: 'ado',
  // The plan and review kinds stay agentex.azure-bug-*; planName words the refusal for a file
  // that is not this tracker's plan.
  kinds: { plan: ARTIFACT_KIND, review: DUPLICATE_REVIEW_KIND, planName: 'Azure bug plan' },
  parentLabel: 'User Story id',
  sanitize: safeAgentText,
  failureMessage: safeFailureMessage,
  operationName,
  resultMessage,
  agentUrl,
  fieldName,
  parseParentRef: positiveId,
  sameRef,
  readFields,
  readTemplate,
  readParent,
  beforeDiscovery: async () => {},
  // The Bug's own dry run and writes are create-bug.js's: validation, plan, ledger.
  createBug: (args, ctx) => createBug.run(args, ctx),
  parentCandidates: parentBugCandidates,
  projectCandidates,
  duplicateCandidates,
  publicContext,
  intentScaffold: buildIntentTemplate,
  normalizeIntent,
  sanitizeBlock,
  semanticBugPlan,
  semanticBugLedger,
  approvalBug,
  testCase: {
    screen: screenTestCase,
    blockedOptions: blockedTestCaseOptions,
    prepare: prepareTestCase,
    preflight: preflightTestCase,
    execute: executeTestCase,
  },
  // Kept for the tests that import them from bug-report.js.
  ARTIFACT_KIND,
  semanticTestPlan,
};
