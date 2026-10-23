'use strict';
// intent-contract.js — the provider-neutral half of the bug-filing intent: the raw intent
// contract (field names, scaffold sections, test-case actions), the helpers every strategy
// shares (nonEmpty, positiveId, missing) and the evidence normalizer.
//
// It also holds two result helpers that carry no provider knowledge (semanticCreated takes the
// tracker's own URL filter as an argument; notAttempted marks planned writes that never ran).
//
// It lives apart from bug-report.js so the strategies (strategies/ado.js, strategies/jira.js)
// can use it without requiring the spine that requires them.
const path = require('node:path');

function nonEmpty(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function positiveId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const RAW_INTENT_CONTRACT = (() => {
  const requiredScalars = Object.freeze({
    title: 'title',
    summary: 'summary',
    expected: 'expected',
    actual: 'actual',
    severity: 'severity',
    priority: 'priority',
    classificationReason: 'classificationReason',
  });
  const structural = Object.freeze({
    steps: 'steps',
    parentStoryId: 'parentStoryId',
  });
  const runtimeDefaultable = Object.freeze({
    assignedTo: 'assignedTo',
    environment: 'environment',
    bugCategory: 'bugCategory',
    valueArea: 'valueArea',
  });
  const optionalScalars = Object.freeze({
    testConfiguration: 'testConfiguration',
    observedAt: 'observedAt',
  });
  const fields = Object.freeze({
    ...requiredScalars,
    ...structural,
    ...runtimeDefaultable,
    ...optionalScalars,
  });
  const evidenceFields = Object.freeze({
    attach: 'attach',
    reject: 'reject',
    waiveScreenshots: 'waiveScreenshots',
    allowInvalid: 'allowInvalid',
  });
  const rejectEntryFields = Object.freeze({ file: 'file', reason: 'reason' });
  const duplicateFields = Object.freeze({ allow: 'allow' });
  const testCaseFields = Object.freeze({
    action: 'action',
    planId: 'planId',
    testCaseId: 'testCaseId',
    comment: 'comment',
    runName: 'runName',
    suiteId: 'suiteId',
    title: fields.title,
    allowDuplicate: 'allowDuplicate',
  });
  const testCaseActions = Object.freeze({
    skip: 'skip',
    failExisting: 'fail-existing',
    createNew: 'create-new',
  });
  const scaffold = Object.freeze({
    nulls: Object.freeze([
      ...Object.values(requiredScalars),
      structural.parentStoryId,
      ...Object.values(runtimeDefaultable),
      ...Object.values(optionalScalars),
    ]),
    arrays: Object.freeze([structural.steps]),
    falseFlags: Object.freeze([]),
  });
  const evidenceScaffold = Object.freeze({
    nulls: Object.freeze([]),
    arrays: Object.freeze([evidenceFields.attach, evidenceFields.reject]),
    falseFlags: Object.freeze([evidenceFields.waiveScreenshots, evidenceFields.allowInvalid]),
  });
  const duplicateScaffold = Object.freeze({
    nulls: Object.freeze([]),
    arrays: Object.freeze([]),
    falseFlags: Object.freeze([duplicateFields.allow]),
  });
  const testCaseScaffold = Object.freeze({
    nulls: Object.freeze([
      testCaseFields.action,
      testCaseFields.planId,
      testCaseFields.testCaseId,
      testCaseFields.comment,
      testCaseFields.runName,
      testCaseFields.suiteId,
      testCaseFields.title,
    ]),
    arrays: Object.freeze([]),
    falseFlags: Object.freeze([testCaseFields.allowDuplicate]),
  });
  const testCaseBranches = Object.freeze({
    [testCaseActions.failExisting]: Object.freeze({
      requiredIds: Object.freeze([testCaseFields.testCaseId]),
      optionalText: Object.freeze([testCaseFields.comment, testCaseFields.runName]),
    }),
    [testCaseActions.createNew]: Object.freeze({
      requiredIds: Object.freeze([testCaseFields.suiteId]),
      requiredText: Object.freeze([testCaseFields.title]),
      falseFlags: Object.freeze([testCaseFields.allowDuplicate]),
    }),
  });
  return Object.freeze({
    fields,
    requiredScalars: Object.freeze(Object.values(requiredScalars)),
    scaffold,
    evidence: Object.freeze({
      field: 'evidence', fields: evidenceFields, rejectEntryFields, scaffold: evidenceScaffold,
    }),
    duplicate: Object.freeze({ field: 'duplicate', fields: duplicateFields, scaffold: duplicateScaffold }),
    testCase: Object.freeze({
      field: 'testCase',
      fields: testCaseFields,
      actions: testCaseActions,
      scaffold: testCaseScaffold,
      common: Object.freeze({ requiredIds: Object.freeze([testCaseFields.planId]) }),
      branches: testCaseBranches,
      aliases: Object.freeze({
        none: testCaseActions.skip,
        [testCaseActions.skip]: testCaseActions.skip,
        [testCaseActions.failExisting]: testCaseActions.failExisting,
        [testCaseActions.createNew]: testCaseActions.createNew,
      }),
    }),
  });
})();

function buildScaffoldSection(scaffold) {
  const section = {};
  for (const field of scaffold.nulls) section[field] = null;
  for (const field of scaffold.arrays) section[field] = [];
  for (const field of scaffold.falseFlags) section[field] = false;
  return section;
}

function missing(blocked, field, message, extra = {}) {
  blocked.push({ reason: 'missing-input', field, message, ...extra });
}

function normalizeEvidence(intent, blocked, cwd) {
  const contract = RAW_INTENT_CONTRACT.evidence;
  const entryFields = contract.rejectEntryFields;
  const [attachField, rejectField] = contract.scaffold.arrays;
  const [waiveScreenshotsField, allowInvalidField] = contract.scaffold.falseFlags;
  const evidence = intent[contract.field] || {};
  const attach = evidence[attachField] === undefined ? [] : evidence[attachField];
  const reject = evidence[rejectField] === undefined ? [] : evidence[rejectField];
  const attachPath = `${contract.field}.${attachField}`;
  const rejectPath = `${contract.field}.${rejectField}`;
  if (!Array.isArray(attach)) {
    blocked.push({ reason: 'invalid-input', field: attachPath, message: `${attachPath} must be an array of image paths` });
  } else {
    attach.forEach((file, index) => {
      if (!nonEmpty(file)) {
        blocked.push({ reason: 'invalid-input', field: `${attachPath}[${index}]`, message: 'each attached image needs a path' });
      }
    });
  }
  if (!Array.isArray(reject)) {
    blocked.push({ reason: 'invalid-input', field: rejectPath, message: `${rejectPath} must be an array` });
  }
  const normalizedReject = Array.isArray(reject) ? reject.map((entry) => {
    if (typeof entry === 'string') {
      return { [entryFields.file]: entry, [entryFields.reason]: 'not relevant to this defect' };
    }
    return {
      [entryFields.file]: entry && entry[entryFields.file],
      [entryFields.reason]: entry && entry[entryFields.reason],
    };
  }) : [];
  normalizedReject.forEach((entry, index) => {
    if (!nonEmpty(entry[entryFields.file]) || !nonEmpty(entry[entryFields.reason])) {
      blocked.push({
        reason: 'invalid-input', field: `${rejectPath}[${index}]`,
        message: 'each rejected image needs a file and a relevance reason',
      });
    }
  });
  const normalizedAttach = Array.isArray(attach)
    ? attach.map((file) => path.resolve(cwd, String(file)))
    : [];
  const comparable = (file) => process.platform === 'win32' ? file.toLowerCase() : file;
  const attached = new Set(normalizedAttach.map(comparable));
  normalizedReject.forEach((entry, index) => {
    if (!nonEmpty(entry[entryFields.file])) return;
    const rejected = comparable(path.resolve(cwd, String(entry[entryFields.file])));
    if (attached.has(rejected)) {
      blocked.push({
        reason: 'evidence-conflict', field: `${rejectPath}[${index}].${entryFields.file}`,
        message: `${entry[entryFields.file]} cannot be both attached and rejected; choose one evidence decision`,
      });
    }
  });
  return {
    attach: normalizedAttach,
    reject: normalizedReject,
    waiveScreenshots: evidence[waiveScreenshotsField] === true,
    allowInvalid: evidence[allowInvalidField] === true,
  };
}

// Drops every `url` the tracker's agentUrl filter rejects (a REST route is not for the agent).
function semanticCreated(value, agentUrl) {
  if (Array.isArray(value)) return value.map((item) => semanticCreated(item, agentUrl));
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'url' && !agentUrl(item)) continue;
    result[key] = semanticCreated(item, agentUrl);
  }
  return result;
}

function notAttempted(plan, reason) {
  return (plan || []).map((entry) => ({ ...entry, status: 'not-attempted', reason }));
}

module.exports = {
  RAW_INTENT_CONTRACT, buildScaffoldSection, nonEmpty, positiveId, missing, normalizeEvidence,
  semanticCreated, notAttempted,
};
