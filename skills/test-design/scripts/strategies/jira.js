'use strict';
// strategies/jira.js — the Jira test-design strategy (design §5.8 / Q11).
// Jira has no native Test Case type: /design-test informs the user and asks what
// to create BEFORE any spec exists; the spec carries that choice as
// `artifactType` and this script NEVER defaults it. Steps render as an ADF
// ordered list in the artifact's description; a non-sub-task artifact links
// back to the story via an issue link (the configured/chosen link type, a
// SEPARATE planned intent); a sub-task artifact folds the parent into its
// create (the relations.parent seam). testedBy is never emitted on Jira
// (capabilities.relations.testedBy: false).
const path = require('node:path');
const LIB = path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker');
const fieldCache = require(path.join(LIB, 'cache.js'));
const adf = require(path.join(LIB, 'adf.js'));
const { stepsShapeOk } = require('./common.js');

// Jira artifact bodies: the structured steps render as an ADF ordered list
// (action → expected) in the artifact's description — composed here from the
// structured spec data via the adf.js builders (§5.5); never hand-written ADF.
function buildStepsAdf(steps) {
  return adf.doc(adf.orderedList(steps.map((s) =>
    s.type === 'validate' ? `${s.text} — Expected: ${s.expected}` : s.text)));
}

function checkStepsAdf(c, blocked) {
  return stepsShapeOk(c, blocked) ? buildStepsAdf(c.steps) : null;
}

// `story --id`: today's exact output.
async function readStory(adapter, id) {
  const wi = await adapter.getWorkItem(id);
  const f = (wi && wi.fields) || {};
  const type = (f.issuetype || {}).name || null;
  if (type !== adapter.config.storyType) {
    return { code: 1, out: { ok: false, error: { message: `${id} is a "${type || '?'}", not a "${adapter.config.storyType}" — ask the user for a valid story key` } } };
  }
  const rf = wi.renderedFields || {};
  const acField = adapter.config.acceptanceCriteriaField;
  return {
    code: 0,
    out: {
      ok: true,
      story: {
        id: wi.key || id,
        type,
        title: f.summary || null,
        state: (f.status || {}).name || null,
        url: adapter.webUrl(wi.key || id),
        // Server-rendered HTML — the same shape the agent parses on ADO.
        description: rf.description || null,
        acceptanceCriteria: acField ? (rf[acField] ?? null) : null,
        ...(acField ? {} : { acceptanceCriteriaNote: 'no jira.acceptanceCriteriaField configured — read the ACs from the description' }),
      },
    },
  };
}

// Validation phase — reads + local checks only; NOTHING here writes.
async function validate(adapter, spec, args, cwd) {
  const cfg = adapter.config;
  const blocked = [];
  const validation = {};
  // 1) assignee: spec -> a single configured jira.assignee, then email ->
  //    accountId via ONE user-search read (O5) — fail closed, never invented.
  const configured = cfg.assignees || [];
  const assignee = (spec.assignee && String(spec.assignee).trim()) ||
    (configured.length === 1 ? configured[0] : null);
  if (!assignee) {
    blocked.push({
      reason: 'missing-assignee',
      ...(configured.length > 1 ? { options: configured } : {}),
      message: configured.length > 1
        ? `spec.assignee is empty and jira.assignee lists ${configured.length} options (${configured.join(', ')}) — ask the user which one, never pick silently`
        : 'no assignee — set spec.assignee (ask the user) or jira.assignee in config/project.json',
    });
  }
  validation.assignee = assignee;
  let accountId = null;
  if (assignee) {
    try {
      const users = await adapter.findUser(assignee);
      const exact = users.filter((u) => String(u.emailAddress || '').toLowerCase() === assignee.toLowerCase());
      const pool = exact.length ? exact : users;
      if (pool.length === 1) accountId = pool[0].accountId;
      else {
        blocked.push({
          reason: pool.length === 0 ? 'assignee-not-found' : 'assignee-ambiguous',
          ...(pool.length ? { options: pool.map((u) => ({ accountId: u.accountId, displayName: u.displayName })) } : {}),
          message: pool.length === 0
            ? `no Jira user matches "${assignee}" — Jira assigns by accountId, so an unresolvable email blocks (fails closed)`
            : `${pool.length} Jira users match "${assignee}" — ask the user which accountId, never pick silently`,
        });
      }
    } catch (e) {
      blocked.push({ reason: 'assignee-resolution-failed', message: `the email→accountId read failed — refusing to assign blind (fails closed): ${e.message}` });
    }
  }
  validation.assigneeAccountId = accountId;

  // 2) the story: exists and IS the configured story type.
  let storyKey = spec.storyId;
  try {
    const wi = await adapter.getWorkItem(spec.storyId);
    const f = (wi && wi.fields) || {};
    storyKey = wi.key || spec.storyId;
    validation.story = {
      id: storyKey,
      type: (f.issuetype || {}).name || null,
      title: f.summary || null,
      state: (f.status || {}).name || null,
      url: adapter.webUrl(storyKey),
    };
    if (validation.story.type !== cfg.storyType) {
      blocked.push({
        reason: 'story-not-a-story', story: spec.storyId,
        message: `${spec.storyId} is a "${validation.story.type || '?'}", not a "${cfg.storyType}" — test artifacts are designed against ${cfg.storyType} issues`,
      });
    }
  } catch (e) {
    blocked.push({ reason: 'story-not-found', story: spec.storyId, message: `story ${spec.storyId} could not be read: ${e.message}` });
  }

  // 3) the Q11 artifact choice — REQUIRED and validated against the REAL types.
  let issueTypes = [];
  try { issueTypes = await adapter.listIssueTypes(); }
  catch (e) { blocked.push({ reason: 'issue-types-unavailable', message: `the project's issue types could not be read: ${e.message}` }); }
  let artifact = null;
  if (!spec.artifactType) {
    blocked.push({
      reason: 'missing-artifact-type',
      options: issueTypes.map((t) => (t.subtask ? `${t.name} (sub-task)` : t.name)),
      message: 'Jira has no native Test Case type — the skill informs the user and asks what to create (Q11); ' +
        'the spec carries that choice as artifactType, and this script never defaults it',
    });
  } else {
    artifact = issueTypes.find((t) => t.name === spec.artifactType) ||
      issueTypes.find((t) => t.name.toLowerCase() === String(spec.artifactType).toLowerCase());
    if (!artifact && issueTypes.length) {
      blocked.push({
        reason: 'artifact-type-not-found', options: issueTypes.map((t) => t.name),
        message: `artifactType "${spec.artifactType}" is not one of this project's issue types (${issueTypes.map((t) => t.name).join(', ')}) — the Q11 choice must be one of them`,
      });
    }
  }
  validation.artifactType = artifact ? artifact.name : (spec.artifactType || null);
  const isSubtask = Boolean(artifact && artifact.subtask);

  // 4) the story link (non-sub-task artifacts): configured/chosen, options live,
  //    Relates recommended (A-3) — never invented.
  let linkType = null;
  if (artifact && !isSubtask) {
    linkType = (spec.linkType && String(spec.linkType).trim()) || cfg.bugLinkType || null;
    let liveTypes = null;
    try { liveTypes = (await adapter.listLinkTypes()).map((l) => l.name); } catch { /* options unavailable */ }
    if (!linkType) {
      blocked.push({
        reason: 'missing-link-type',
        ...(liveTypes ? { options: liveTypes } : {}),
        message: 'no link type chosen — the artifact links back to the story via an issue link; ' +
          'ask the user which type ("Relates" is the recommended default) or set jira.bugLinkType in config/project.json',
      });
    } else if (liveTypes && !liveTypes.includes(linkType)) {
      blocked.push({
        reason: 'link-type-not-found', options: liveTypes,
        message: `link type "${linkType}" is not one of this site's issue link types (${liveTypes.join(', ')}) — never invented`,
      });
    }
  }
  validation.linkType = linkType;

  // 5) per case: title checks + in-spec uniqueness + the exact-title dup check
  //    (FAILS CLOSED) + steps -> ADF.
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
      blocked.push({ reason: 'duplicate-title-in-spec', title: c.title, message: `"${c.title}" appears more than once in the spec — one artifact per condition` });
    }
    seen.set(c.title, true);
    try {
      const dupes = await adapter.findByTitle(validation.artifactType || 'Task', c.title);
      entry.duplicates = dupes;
      if (dupes.length && !args['allow-duplicate']) {
        blocked.push({
          reason: 'duplicate-title', title: c.title, ids: dupes,
          message: `${dupes.length} existing issue(s) share this exact title (${dupes.join(', ')}) — confirm with the user, then pass --allow-duplicate`,
        });
      }
    } catch (e) {
      blocked.push({ reason: 'dup-check-failed', title: c.title, message: `duplicate check failed — refusing to create blind (fails closed): ${e.message}` });
    }
    entry.descriptionAdf = checkStepsAdf(c, blocked);
    if (entry.descriptionAdf) entry.steps = c.steps.length;
    perCase.push(entry);
  }
  validation.cases = perCase.map(({ descriptionAdf, ...rest }) => rest);

  // 6) createmeta cache for the artifact type — the fields this flow sends must
  //    exist on the create screen (no blind emission, no server 400 surprises).
  let cacheInfo = null;
  if (artifact) {
    try {
      cacheInfo = await fieldCache.ensure(cwd, adapter, { types: [artifact.name], refresh: Boolean(args['refresh-fields']) });
      const fieldMap = (cacheInfo.cache.types[artifact.name] && cacheInfo.cache.types[artifact.name].fields) || {};
      if (!fieldMap.description) {
        blocked.push({ reason: 'field-not-on-type', field: 'description', message: `field description does not exist on this project's "${artifact.name}" create screen — the steps list has nowhere to live` });
      }
      if (isSubtask && !fieldMap.parent) {
        blocked.push({ reason: 'field-not-on-type', field: 'parent', message: `field parent does not exist on this project's "${artifact.name}" create screen — a sub-task artifact cannot be created` });
      }
    } catch (e) {
      blocked.push({ reason: 'field-cache-failed', message: `field metadata could not be read: ${e.message}` });
    }
  }
  validation.validateOnly = 'unsupported-on-jira';

  const fieldsFor = (c, descriptionAdf) => ({
    summary: c.title,
    description: descriptionAdf,
    ...(accountId ? { assignee: { accountId } } : {}),
  });
  const relationsFor = () => (isSubtask ? { relations: [{ rel: 'parent', targetId: storyKey }] } : {});

  return {
    blocked, validation, cacheInfo, cacheStale: false,
    ctx: { perCase, artifact, isSubtask, linkType, storyKey, fieldsFor, relationsFor, storyRef: storyKey },
  };
}

async function plan(adapter, spec, ctx) {
  const { perCase, artifact, isSubtask, linkType, storyKey, fieldsFor, relationsFor } = ctx;
  const entries = [];
  for (let i = 0; i < spec.cases.length; i++) {
    const c = spec.cases[i];
    const dCreate = await adapter.createWorkItem(artifact.name, {
      fields: fieldsFor(c, perCase[i].descriptionAdf), ...relationsFor(),
    }, { execute: false });
    entries.push({
      step: 'create-artifact', title: c.title,
      describe: `${dCreate.method} ${dCreate.url}${isSubtask ? ` (fields.parent -> ${storyKey} inline — atomic)` : ''}`,
      request: dCreate,
    });
    if (!isSubtask) {
      const dLink = await adapter.addRelation('{new-artifact-key}', linkType, storyKey, { execute: false });
      entries.push({
        step: 'link-artifact', title: c.title,
        describe: `${dLink.method} ${dLink.url} (${linkType} -> story ${storyKey} — a separate write, planned and ledgered)`,
        request: dLink,
      });
    }
  }
  return entries;
}

function intents(adapter, spec, ctx, created) {
  const { perCase, artifact, isSubtask, linkType, storyKey, fieldsFor, relationsFor } = ctx;
  const list = [];
  for (let i = 0; i < spec.cases.length; i++) {
    const c = spec.cases[i];
    let newKey = null;
    list.push({
      step: 'create-artifact',
      describe: `create ${artifact.name} "${c.title}" (POST /rest/api/3/issue${isSubtask ? ', fields.parent inline' : ''})`,
      run: async () => {
        const r = await adapter.createWorkItem(artifact.name, {
          fields: fieldsFor(c, perCase[i].descriptionAdf), ...relationsFor(),
        }, { execute: true });
        newKey = r.id;
        created.push({ id: r.id, url: r.url, title: c.title });
        return { id: r.id, url: r.url };
      },
    });
    if (!isSubtask) {
      list.push({
        step: 'link-artifact',
        describe: `link "${c.title}" -> story ${storyKey} (${linkType}, POST /rest/api/3/issueLink)`,
        run: async () => {
          await adapter.addRelation(newKey, linkType, storyKey, { execute: true });
          return { id: newKey };
        },
      });
    }
  }
  return list;
}

// ---- the free read of a story's linked cases (S-3) --------------------------
const SEP = ' — Expected: ';
function adfText(n) {
  if (!n) return '';
  if (n.type === 'text') return n.text || '';
  if (n.type === 'hardBreak') return '\n';
  return (Array.isArray(n.content) ? n.content : []).map(adfText).join('');
}
function firstOrderedList(n) {
  if (!n || typeof n !== 'object') return null;
  if (n.type === 'orderedList') return n;
  for (const k of Array.isArray(n.content) ? n.content : []) { const hit = firstOrderedList(k); if (hit) return hit; }
  return null;
}
// The description's first ordered list -> [{type, text, expected?}], the inverse
// of buildStepsAdf: an item with " — Expected: " is a validate step. null when
// there is no list; it never throws.
function parseStepsAdf(description) {
  const list = firstOrderedList(description);
  if (!list || !Array.isArray(list.content) || !list.content.length) return null;
  return list.content.map((li) => {
    const t = adfText(li);
    const at = t.indexOf(SEP);
    return at === -1 ? { type: 'action', text: t } : { type: 'validate', text: t.slice(0, at), expected: t.slice(at + SEP.length) };
  });
}

const CASE_FIELDS = ['summary', 'status', 'issuetype', 'description'];

// listCases(adapter, storyRef, {fields}) -> {story, cases}: free reads only —
// the story with its links and sub-tasks, then ONE bulk read for the
// descriptions. Every linked issue (any link type) and every sub-task comes
// back; the reviewer filters by artifact type and title grammar.
async function listCases(adapter, storyRef, { fields } = {}) {
  const wi = await adapter.getWorkItem(storyRef, { fields: ['summary', 'status', 'issuetype', 'issuelinks', 'subtasks'] });
  const f = (wi && wi.fields) || {};
  const key = wi.key || storyRef;
  const story = { id: key, title: f.summary || null, url: adapter.webUrl(key) };
  const found = new Map(); // key -> { via, brief }
  for (const l of f.issuelinks || []) {
    const other = l.outwardIssue || l.inwardIssue;
    if (other && other.key && !found.has(other.key)) found.set(other.key, { via: `link:${(l.type || {}).name || '?'}`, brief: other });
  }
  for (const st of f.subtasks || []) {
    if (st && st.key && !found.has(st.key)) found.set(st.key, { via: 'sub-task', brief: st });
  }
  if (!found.size) return { story, cases: [] };
  const { items } = await adapter.getWorkItems([...found.keys()], { fields: fields && fields.length ? fields : CASE_FIELDS });
  const full = new Map(items.map((it) => [String(it.key), it]));
  const cases = [...found].map(([k, { via, brief }]) => {
    const cf = ((full.get(k) || brief).fields) || {};
    const steps = full.has(k) ? parseStepsAdf(cf.description) : null;
    return {
      id: k,
      title: cf.summary || null,
      state: (cf.status || {}).name || null,
      type: (cf.issuetype || {}).name || null,
      via,
      url: adapter.webUrl(k),
      steps,
      ...(steps ? {} : { stepsNote: full.has(k) ? 'the description holds no ordered list of steps' : 'the issue could not be read in full — steps unavailable' }),
    };
  });
  return { story, cases };
}

module.exports = { provider: 'jira', readStory, validate, plan, intents, listCases, buildStepsAdf, parseStepsAdf };
