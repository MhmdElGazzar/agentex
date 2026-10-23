'use strict';
// Project-wide Bug cache for duplicate review — a local mirror of the project's recent
// Bugs, so a filing ranks its defect against Bugs under OTHER stories too, without
// reading every one of them on every filing.
//
// File: <project>/.agentex/cache/bugs/tracker-bugs-<provider>.json (ado, jira). Its folder carries its own
// `.gitignore` (`*`), so the mirror stays out of git even for a team that opted in to
// committing .agentex/cache/ (the field cache): it is a copy of the board — Bug titles and
// repro text — rewritten on every sync, and committing it would only spread stale copies.
// Azure stays the source of truth: every sync()
// re-reads, in one WIQL query + one batch read, the Bugs changed since the last sync,
// so a Bug someone filed a minute ago is in the candidate set. A sync that cannot
// complete throws — the caller fails the duplicate check closed and never ranks
// against a stale mirror.
//
// Scope: Bugs in the configured project (under azure.areaPath when set) changed in the
// last azure.bugCacheDays days (default 365; 0 turns the cache off). On Jira the same shape
// holds with jira.bugCacheDays and a JQL delta on `updated` (see syncJira). The delta query is
// day-precise (WIQL's default), so it re-reads from the day before the last sync — a
// superset, never a gap. A full rebuild runs when the file is missing, corrupt, or
// belongs to another org/project/scope, or when the last full build is older than
// FULL_REBUILD_DAYS (that is what drops Bugs deleted or moved out of scope), or on
// demand (`refresh`, bug-report.js --refresh-bugs). A response that is not a complete
// answer — a WIQL result without a work-item list, a batch hole, an item with no id or
// type — throws rather than shrinking the mirror.
const fs = require('node:fs');
const path = require('node:path');
const pc = require(path.join(__dirname, '..', '..', '..', 'scripts', 'lib', 'project_config.js'));

const SCHEMA_VERSION = 1;
const DEFAULT_WINDOW_DAYS = 365;
const FULL_REBUILD_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const FIELDS = Object.freeze({
  id: 'System.Id',
  type: 'System.WorkItemType',
  title: 'System.Title',
  state: 'System.State',
  parent: 'System.Parent',
  changed: 'System.ChangedDate',
  reproSteps: 'Microsoft.VSTS.TCM.ReproSteps',
});

function cacheFile(cwd, provider = 'ado') {
  return path.join(cwd, '.agentex', 'cache', 'bugs', `tracker-bugs-${provider}.json`);
}

// azure.bugCacheDays: a non-negative integer; absent means DEFAULT_WINDOW_DAYS.
function windowDays(cwd, block = 'azure') {
  const az = pc.loadProjectConfig(cwd)[block] || {};
  if (az.bugCacheDays === undefined || az.bugCacheDays === null) return DEFAULT_WINDOW_DAYS;
  const n = az.bugCacheDays;
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`config/project.json: ${block}.bugCacheDays must be a non-negative whole number of days (got ${JSON.stringify(n)}); 0 turns the project-wide Bug cache off`);
  }
  return n;
}

const wiqlEsc = (s) => String(s).replace(/'/g, "''");
const day = (date) => date.toISOString().slice(0, 10);

function scopeWiql(project, areaPath, sinceDay) {
  return 'SELECT [System.Id] FROM WorkItems' +
    ` WHERE [System.TeamProject] = '${wiqlEsc(project)}'` +
    " AND [System.WorkItemType] = 'Bug'" +
    ` AND [System.ChangedDate] >= '${sinceDay}'` +
    (areaPath ? ` AND [System.AreaPath] UNDER '${wiqlEsc(areaPath)}'` : '') +
    ' ORDER BY [System.Id]';
}

function scopeOf(adapter, days) {
  return {
    provider: adapter.name,
    org: adapter.config.base,
    project: adapter.config.project,
    areaPath: adapter.config.areaPath || null,
    windowDays: days,
  };
}

function sameScope(a, b) {
  return ['provider', 'org', 'project', 'areaPath', 'windowDays'].every((k) => a[k] === b[k]);
}

function readIfValid(cwd, scope, now, provider = 'ado') {
  let disk;
  try { disk = JSON.parse(fs.readFileSync(cacheFile(cwd, provider), 'utf8')); }
  catch { return null; }
  if (!disk || disk.schemaVersion !== SCHEMA_VERSION || !disk.scope || !sameScope(disk.scope, scope)) return null;
  if (!disk.bugs || typeof disk.bugs !== 'object' || Array.isArray(disk.bugs)) return null;
  const synced = Date.parse(disk.syncedAt);
  const built = Date.parse(disk.fullBuiltAt);
  if (!Number.isFinite(synced) || !Number.isFinite(built)) return null;
  if (now.getTime() - built > FULL_REBUILD_DAYS * DAY_MS) return null;
  return disk;
}

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ignore = path.join(path.dirname(file), '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# AgenTeX bug mirror: a local copy of the board, never committed\n*\n');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function idsFrom(res) {
  const rows = Array.isArray(res) ? res : res && res.workItems;
  if (!Array.isArray(rows)) throw new Error('the Bug query returned no work-item list — refusing to treat it as "no changes"');
  return rows.map((row) => {
    const id = Number(row && row.id);
    if (!Number.isInteger(id) || id <= 0) throw new Error('the Bug query returned a row without a valid work-item id');
    return id;
  });
}

// Bring the mirror up to date and return its Bugs. `toEntry(workItem)` turns a batch
// item into the stored entry (the caller owns HTML stripping); the stored entry also
// carries parentId and changedDate. Returns { enabled:false } when the window is 0.
async function sync(cwd, adapter, { now = new Date(), toEntry, refresh = false } = {}) {
  if (adapter.name === 'jira') return syncJira(cwd, adapter, { now, toEntry, refresh });
  if (adapter.name !== 'ado') throw new Error(`there is no Bug mirror for tracker provider '${adapter.name}' — refusing to run another provider's query`);
  const days = windowDays(cwd);
  if (days === 0) return { enabled: false, bugs: [] };
  if (typeof adapter.getWorkItems !== 'function' || typeof adapter.query !== 'function') {
    throw new Error('this tracker adapter cannot batch-read Bugs for the project-wide cache');
  }
  const scope = scopeOf(adapter, days);
  const previous = refresh ? null : readIfValid(cwd, scope, now);
  const windowStart = new Date(now.getTime() - days * DAY_MS);
  // A syncedAt from a clock that ran ahead must not push the delta into the future.
  const since = previous
    ? new Date(Math.max(Math.min(Date.parse(previous.syncedAt), now.getTime()) - DAY_MS, windowStart.getTime()))
    : windowStart;

  const ids = idsFrom(await adapter.query(scopeWiql(scope.project, scope.areaPath, day(since))));
  const bugs = previous ? { ...previous.bugs } : {};
  if (ids.length) {
    const batch = await adapter.getWorkItems(ids, { fields: Object.values(FIELDS) });
    const missing = (batch && batch.missing) || [];
    if (missing.length) {
      throw new Error(`the Bug batch read omitted ${missing.map((id) => `#${id}`).join(', ')} — refusing a partial mirror`);
    }
    const items = (batch && batch.items) || [];
    const requested = new Set(ids);
    if (items.length !== ids.length) throw new Error(`the Bug batch read returned ${items.length} of ${ids.length} work items — refusing a partial mirror`);
    for (const wi of items) {
      const f = (wi && wi.fields) || {};
      const id = Number(wi && wi.id);
      if (!requested.has(id)) throw new Error(`the Bug batch read returned an unrequested or invalid work item (${JSON.stringify(wi && wi.id)})`);
      if (typeof f[FIELDS.type] !== 'string' || !f[FIELDS.type]) throw new Error(`the Bug batch read returned #${id} without its work item type — refusing a partial mirror`);
      if (f[FIELDS.type] !== 'Bug') { delete bugs[id]; continue; }
      bugs[id] = {
        ...(toEntry ? toEntry(wi) : { id, title: f[FIELDS.title] || null, state: f[FIELDS.state] || null }),
        id,
        parentId: Number.isInteger(f[FIELDS.parent]) ? f[FIELDS.parent] : null,
        changedDate: f[FIELDS.changed] || null,
      };
    }
  }
  // Keep the mirror inside its window: a Bug untouched for longer than the window
  // leaves it (the next full rebuild would drop it anyway).
  for (const [id, bug] of Object.entries(bugs)) {
    const changed = Date.parse(bug.changedDate);
    if (Number.isFinite(changed) && changed < windowStart.getTime()) delete bugs[id];
  }

  const value = {
    schemaVersion: SCHEMA_VERSION,
    scope,
    fullBuiltAt: previous ? previous.fullBuiltAt : now.toISOString(),
    syncedAt: now.toISOString(),
    bugs,
  };
  writeAtomic(cacheFile(cwd), value);
  return {
    enabled: true,
    mode: previous ? 'delta' : 'full',
    changed: ids.length,
    bugs: Object.values(bugs).sort((a, b) => a.id - b.id),
    syncedAt: value.syncedAt,
  };
}

// ── Jira ─────────────────────────────────────────────────────────────────────────────────────
// The same mirror over JQL: Bugs of the project `updated` inside jira.bugCacheDays, read through
// adapter.query (which pages itself up to the search cap and reports `truncated`). A truncated
// answer continues after the last key (`key > <last> ORDER BY key`), up to MAX_ROUNDS rounds —
// WIQL's own 20,000 ceiling — and a still-truncated last round fails closed. Entries are keyed
// by issue key; parentId is the lowest-sorted linked issue of the story type (null when none).
const MAX_ROUNDS = 20;
const JIRA_FIELDS = Object.freeze(['summary', 'status', 'issuetype', 'description', 'issuelinks', 'updated']);

function incomplete(message) {
  const e = new Error(message);
  e.incomplete = true;
  return e;
}

const jqlQuote = (s) => `"${String(s).replace(/(["\\])/g, '\\$1')}"`;

function scopeJql(project, sinceDay, afterKey) {
  return `project = ${jqlQuote(project)} AND issuetype = Bug AND updated >= "${sinceDay}"` +
    `${afterKey ? ` AND key > ${afterKey}` : ''} ORDER BY key ASC`;
}

async function readJiraBugs(adapter, sinceDay) {
  const issues = [];
  let afterKey = null;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const res = await adapter.query(scopeJql(adapter.config.project, sinceDay, afterKey), { fields: [...JIRA_FIELDS] });
    if (!res || !Array.isArray(res.issues)) throw incomplete('the Bug search returned no issue list — refusing to treat it as "no changes"');
    issues.push(...res.issues);
    if (!res.truncated) return issues;
    const last = res.issues[res.issues.length - 1];
    if (!last || !last.key) throw incomplete('a truncated Bug search page came back without a last key — refusing a partial mirror');
    afterKey = last.key;
  }
  throw incomplete(`over ${(MAX_ROUNDS * 1000).toLocaleString('en-US')} Bugs in the window: lower jira.bugCacheDays (0 turns it off)`);
}

function linkedStoryKey(issue, storyType) {
  const links = issue.fields && issue.fields.issuelinks;
  const keys = [];
  for (const link of Array.isArray(links) ? links : []) {
    for (const side of [link && link.inwardIssue, link && link.outwardIssue]) {
      const type = side && side.fields && side.fields.issuetype && side.fields.issuetype.name;
      if (side && side.key && type === storyType) keys.push(side.key);
    }
  }
  return keys.sort()[0] || null;
}

async function syncJira(cwd, adapter, { now, toEntry, refresh }) {
  const days = windowDays(cwd, 'jira');
  if (days === 0) return { enabled: false, bugs: [] };
  if (typeof adapter.query !== 'function') throw new Error('this tracker adapter cannot search Bugs for the project-wide cache');
  const scope = {
    provider: adapter.name, org: adapter.config.base, project: adapter.config.project, areaPath: null, windowDays: days,
  };
  const previous = refresh ? null : readIfValid(cwd, scope, now, 'jira');
  const windowStart = new Date(now.getTime() - days * DAY_MS);
  const since = previous
    ? new Date(Math.max(Math.min(Date.parse(previous.syncedAt), now.getTime()) - DAY_MS, windowStart.getTime()))
    : windowStart;

  const issues = await readJiraBugs(adapter, day(since));
  const bugs = previous ? { ...previous.bugs } : {};
  for (const issue of issues) {
    const key = issue && issue.key;
    const type = issue && issue.fields && issue.fields.issuetype && issue.fields.issuetype.name;
    if (!key) throw incomplete('the Bug search returned an issue without a key — refusing a partial mirror');
    if (typeof type !== 'string' || !type) throw incomplete(`the Bug search returned ${key} without its issue type — refusing a partial mirror`);
    if (type !== 'Bug') { delete bugs[key]; continue; }
    bugs[key] = {
      ...(toEntry ? toEntry(issue) : { id: key, title: issue.fields.summary || null, state: (issue.fields.status || {}).name || null }),
      id: key,
      parentId: linkedStoryKey(issue, adapter.config.storyType),
      changedDate: issue.fields.updated || null,
    };
  }
  for (const [key, bug] of Object.entries(bugs)) {
    const changed = Date.parse(bug.changedDate);
    if (Number.isFinite(changed) && changed < windowStart.getTime()) delete bugs[key];
  }
  const value = {
    schemaVersion: SCHEMA_VERSION,
    scope,
    fullBuiltAt: previous ? previous.fullBuiltAt : now.toISOString(),
    syncedAt: now.toISOString(),
    bugs,
  };
  writeAtomic(cacheFile(cwd, 'jira'), value);
  return {
    enabled: true,
    mode: previous ? 'delta' : 'full',
    changed: issues.length,
    bugs: Object.values(bugs).sort((a, b) => (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0))),
    syncedAt: value.syncedAt,
  };
}

module.exports = { sync, cacheFile, windowDays, scopeWiql, scopeJql, FIELDS, DEFAULT_WINDOW_DAYS, FULL_REBUILD_DAYS, MAX_ROUNDS };
