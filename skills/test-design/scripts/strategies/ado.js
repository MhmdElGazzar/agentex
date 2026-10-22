'use strict';
// strategies/ado.js — the Azure DevOps test-design strategy: story read, the
// validation phase (reads + local checks only), the plan, and the write
// intents, in this provider's exact wording and request order. The spine
// (../create-cases.js) owns args, USAGE, spec read, output shapes, WritePlan
// and error mapping; see strategies/index.js for the contract.
const path = require('node:path');
const LIB = path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker');
const fieldCache = require(path.join(LIB, 'cache.js'));
const { stepsShapeOk } = require('./common.js');

// PINNED: the ONLY link this script creates on ADO. One ADO link, two views: the
// REVERSE side lives on the Test Case and renders on the story as
// "Tested By ->" (the story-side view is TestedBy-Forward). Live verification
// of the direction pair is deferred to the release smoke; this constant is the
// one place it lives and the sibling test pins it.
const TESTED_BY_LINK = 'Microsoft.VSTS.Common.TestedBy-Reverse';
const STEPS_FIELD = 'Microsoft.VSTS.TCM.Steps';

// PINNED: the Steps-XML ID scheme — container id="0", step IDs starting at 2
// and incrementing by 1 (id="1" is reserved), `last` = the highest ID used.
// Live-verified against portal-authored Steps XML on the maintainer's private
// ADO project (2026-08-28, read-only): <steps id="0" last="N"> with step ids
// 2,3,4,… The sibling test pins the exact output; any later correction is a
// one-line change here.
const STEP_ID_START = 2;
const STEP_ID_STEP = 1;

const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// steps: [{type: 'action'|'validate', text, expected?}] -> the Steps XML value.
// ActionStep: second parameterizedString ALWAYS empty. ValidateStep: first =
// what the user does/checks, second = the expected result.
function buildStepsXml(steps) {
  let id = STEP_ID_START - STEP_ID_STEP;
  const parts = steps.map((s) => {
    id += STEP_ID_STEP;
    if (s.type === 'validate') {
      return `<step id="${id}" type="ValidateStep">` +
        `<parameterizedString isformatted="true">${escXml(s.text)}</parameterizedString>` +
        `<parameterizedString isformatted="true">${escXml(s.expected)}</parameterizedString>` +
        '</step>';
    }
    return `<step id="${id}" type="ActionStep">` +
      `<parameterizedString isformatted="true">${escXml(s.text)}</parameterizedString>` +
      '<parameterizedString isformatted="true"/>' +
      '</step>';
  });
  return `<steps id="0" last="${id}">${parts.join('')}</steps>`;
}

const webUrl = (adapter, id) =>
  `${adapter.config.base}/${encodeURIComponent(adapter.config.project)}/_workitems/edit/${id}`;

function checkSteps(c, blocked) {
  return stepsShapeOk(c, blocked) ? buildStepsXml(c.steps) : null;
}

// `story --id`: today's exact output.
async function readStory(adapter, id) {
  const wi = await adapter.getWorkItem(id, { expand: 'all' });
  const f = (wi && wi.fields) || {};
  const type = f['System.WorkItemType'] || null;
  if (type !== 'User Story') {
    return { code: 1, out: { ok: false, error: { message: `#${id} is a "${type || '?'}", not a User Story — ask the user for a valid story id` } } };
  }
  return {
    code: 0,
    out: {
      ok: true,
      story: {
        id: wi.id,
        type,
        title: f['System.Title'] || null,
        state: f['System.State'] || null,
        iterationPath: f['System.IterationPath'] || null,
        areaPath: f['System.AreaPath'] || null,
        url: webUrl(adapter, wi.id),
        description: f['System.Description'] || null,
        acceptanceCriteria: f['Microsoft.VSTS.Common.AcceptanceCriteria'] || null,
        relations: wi.relations || [],
      },
    },
  };
}

// ---- validation phase (shared by dry run and the pre-write guard) -------------
// Reads + local checks only — NOTHING here writes to the board.
async function validate(adapter, spec, args, cwd) {
  const cfg = adapter.config;
  const blocked = [];
  const validation = {};
  let cacheStale = false;

  // 1) assignee: spec -> a single configured azure.assignee — never invented.
  const configured = cfg.assignees || [];
  const assignee = (spec.assignee && String(spec.assignee).trim()) ||
    (configured.length === 1 ? configured[0] : null);
  if (!assignee) {
    blocked.push({
      reason: 'missing-assignee',
      ...(configured.length > 1 ? { options: configured } : {}),
      message: configured.length > 1
        ? `spec.assignee is empty and azure.assignee lists ${configured.length} options (${configured.join(', ')}) — ask the user which one, never pick silently`
        : 'no assignee — set spec.assignee (ask the user) or azure.assignee in config/project.json',
    });
  }
  validation.assignee = assignee;

  // 2) the story: exists, IS a User Story, iteration/area re-read fresh
  //    (never from the spec).
  let story = { id: spec.storyId };
  try {
    const wi = await adapter.getWorkItem(spec.storyId, { expand: 'all' });
    const f = (wi && wi.fields) || {};
    story = {
      id: spec.storyId,
      type: f['System.WorkItemType'] || null,
      title: f['System.Title'] || null,
      state: f['System.State'] || null,
      iterationPath: f['System.IterationPath'] || null,
      areaPath: f['System.AreaPath'] || null,
      url: webUrl(adapter, spec.storyId),
    };
    if (story.type !== 'User Story') {
      blocked.push({
        reason: 'story-not-a-user-story', story: spec.storyId,
        message: `#${spec.storyId} is a "${story.type || '?'}", not a User Story — test cases are designed against User Stories`,
      });
    }
  } catch (e) {
    blocked.push({ reason: 'story-not-found', story: spec.storyId, message: `story #${spec.storyId} could not be read: ${e.message}` });
  }
  validation.story = story;

  // 3) per case: title checks + in-spec uniqueness + the board duplicate-title
  //    check (FAILS CLOSED) + step structure -> Steps XML.
  const seen = new Map();
  const perCase = [];
  for (const c of spec.cases) {
    const entry = { title: (c && c.title) || null };
    if (!c || typeof c.title !== 'string' || !c.title.trim()) {
      blocked.push({ reason: 'bad-title', title: entry.title, message: 'every case needs a non-empty title' });
      perCase.push(entry);
      continue;
    }
    if (seen.has(c.title)) {
      blocked.push({ reason: 'duplicate-title-in-spec', title: c.title, message: `"${c.title}" appears more than once in the spec — one test case per condition` });
    }
    seen.set(c.title, true);
    try {
      const dupes = await adapter.findByTitle('Test Case', c.title);
      entry.duplicates = dupes;
      if (dupes.length && !args['allow-duplicate']) {
        blocked.push({
          reason: 'duplicate-title', title: c.title, ids: dupes,
          message: `${dupes.length} existing Test Case(s) share this exact title (#${dupes.join(', #')}) — confirm with the user, then pass --allow-duplicate`,
        });
      }
    } catch (e) {
      blocked.push({ reason: 'dup-check-failed', title: c.title, message: `duplicate check failed — refusing to create blind (fails closed): ${e.message}` });
    }
    entry.stepsXml = checkSteps(c, blocked);
    if (entry.stepsXml) entry.steps = c.steps.length;
    perCase.push(entry);
  }
  validation.cases = perCase.map(({ stepsXml, ...rest }) => rest);

  // 4) field cache (Test Case type merged additively) + existence validation
  //    for the fields this flow uniquely sends.
  let cacheInfo = null; let fieldMap = {};
  try {
    cacheInfo = await fieldCache.ensure(cwd, adapter, { types: ['Test Case'], refresh: Boolean(args['refresh-fields']) });
    fieldMap = (cacheInfo.cache.types['Test Case'] && cacheInfo.cache.types['Test Case'].fields) || {};
  } catch (e) {
    blocked.push({ reason: 'field-cache-failed', message: `field metadata could not be read: ${e.message}` });
  }
  const toValidate = [{ field: STEPS_FIELD, value: '<steps/>' }];
  if (cacheInfo) {
    const results = fieldCache.validateValues(cacheInfo.cache, 'Test Case', toValidate);
    validation.fields = results;
    for (const r of results) {
      if (r.ok) continue;
      blocked.push({
        reason: r.reason, field: r.field, value: r.value,
        ...(r.allowedValues ? { allowedValues: r.allowedValues } : {}),
        message: r.reason === 'field-not-on-type'
          ? `field ${r.field} does not exist on this project's Test Case type — it cannot be emitted blind`
          : `"${r.value}" is not a valid value for ${r.field} — valid: ${r.allowedValues.join(' | ')}`,
      });
    }
  }

  // The fields each create sends: iteration/area are the STORY'S, always.
  const fieldsFor = (c, stepsXml) => ({
    'System.Title': c.title,
    [STEPS_FIELD]: stepsXml,
    ...(story.iterationPath ? { 'System.IterationPath': story.iterationPath } : {}),
    ...(story.areaPath ? { 'System.AreaPath': story.areaPath } : {}),
    'System.AssignedTo': assignee,
  });

  // 5) ONE representative server-side validateOnly probe (the first case) —
  //    dry run only; the real creates carry the same validation server-side.
  if (!args.execute && blocked.length === 0 && adapter.capabilities.validateOnly) {
    try {
      await adapter.createWorkItem('Test Case', {
        fields: fieldsFor(spec.cases[0], perCase[0].stepsXml),
        relations: [{ rel: TESTED_BY_LINK, targetId: spec.storyId }],
      }, { validateOnly: true, execute: true });
      validation.validateOnly = 'passed';
    } catch (e) {
      // The server rejected what the cache accepted — re-fetch the REAL current
      // field map live (no error-prose parsing, no cache write, no retry).
      const staleFields = [];
      try {
        const live = await fieldCache.liveFieldMap(adapter, 'Test Case');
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

  return { blocked, validation, cacheInfo, cacheStale, ctx: { perCase, fieldsFor, storyRef: spec.storyId } };
}

// The PLAN: every intended create, in order, with its exact route — rendered by
// the agent on the consolidated screen. Nothing has been written.
async function plan(adapter, spec, ctx) {
  const entries = [];
  for (let i = 0; i < spec.cases.length; i++) {
    const c = spec.cases[i];
    const d = await adapter.createWorkItem('Test Case', {
      fields: ctx.fieldsFor(c, ctx.perCase[i].stepsXml),
      relations: [{ rel: TESTED_BY_LINK, targetId: spec.storyId }],
    }, { execute: false });
    entries.push({
      step: 'create-test-case', title: c.title,
      describe: `${d.method} ${d.url} (${TESTED_BY_LINK} -> story #${spec.storyId} inline — atomic)`,
      request: d,
    });
  }
  return entries;
}

// WRITE intents (only past explicit --execute, i.e. past the user's one approval).
function intents(adapter, spec, ctx, created) {
  return spec.cases.map((c, i) => ({
    step: 'create-test-case',
    describe: `create Test Case "${c.title}" (POST _apis/wit/workitems/$Test Case, Tested By -> story #${spec.storyId} inline)`,
    run: async () => {
      const r = await adapter.createWorkItem('Test Case', {
        fields: ctx.fieldsFor(c, ctx.perCase[i].stepsXml),
        relations: [{ rel: TESTED_BY_LINK, targetId: spec.storyId }],
      }, { execute: true });
      created.push({ id: r.id, url: r.url, title: c.title });
      return { id: r.id, url: r.url };
    },
  }));
}

module.exports = { provider: 'ado', readStory, validate, plan, intents, buildStepsXml, TESTED_BY_LINK };
