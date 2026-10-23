'use strict';
// m14 skill-rename-notice — REPORT-ONLY. A skill the plugin renamed keeps working in nothing
// of the user's: there is no alias. When a file the user owns still names an old skill, this
// prints ONE [flag] line (paths and line numbers only, never file content) and changes nothing.
// It never adds a [manual] item, so it never withholds the version stamp, and it never throws:
// a notice must not block a migration or turn a run red (an internal error is its own flag).
//
// State-based like m08: runs on every migrating run and speaks only while a reference remains.
// RENAMED_SKILLS and REMOVED_SKILLS are notice tables, not aliases: nothing resolves through them.
// A removed skill has no successor: its line says so and names the files, nothing else.
const fs = require('fs');
const path = require('path');

const RENAMED_SKILLS = [{ from: 'bug-report-azure', to: 'bug-report' }];
const REMOVED_SKILLS = [{ name: 'azure-integration' }];

const MAX_BYTES = 1024 * 1024;   // per file
const MAX_FILES = 2000;          // files read per run
const SHOWN = 5;                 // path:line entries printed before "+N more"
const SKIP_DIRS = new Set(['.git', 'node_modules']);   // at any depth
const SKIP_ROOTED = new Set(['executions', '.agentex/scratch']);   // from the project root only

// The places a user writes the name: [project-relative dir or file, filename test]. null = a single file.
const SET = [
  { rel: 'CLAUDE.md' }, { rel: 'CLAUDE.local.md' }, { rel: '.agentex/plugin-learnings.md' },
  { rel: '.claude', ext: /\.(md|json)$/ }, { rel: 'knowledge', ext: /\.md$/ }, { rel: 'test', ext: /\.md$/ },
];

const tokenRe = (from) => new RegExp(`(?<![\\w-])(?:agentex:)?${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);

function* candidates(root) {
  for (const entry of SET) {
    const start = path.join(root, entry.rel);
    let st;
    try { st = fs.lstatSync(start); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (!entry.ext) { if (st.isFile()) yield { full: start, rel: entry.rel }; continue; }
    if (st.isDirectory()) yield* walk(start, root, entry.ext);
  }
}

function* walk(dir, root, ext) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || SKIP_ROOTED.has(rel)) continue;
      yield* walk(full, root, ext);
    } else if (e.isFile() && ext.test(e.name)) yield { full, rel };
  }
}

function scan(root, rename) {
  const re = tokenRe(rename.from);
  const hits = [];
  let read = 0;
  const seen = new Set();
  for (const { full, rel } of candidates(root)) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (++read > MAX_FILES) break;
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.size > MAX_BYTES) continue;
      const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
      const i = lines.findIndex((l) => re.test(l));
      if (i >= 0) hits.push(`${rel}:${i + 1}`);
      // a fork whose own text is silent is still named by its folder
      else if (rel.split('/').some((seg) => re.test(seg))) hits.push(`${rel}:1`);
    } catch { /* unreadable: skipped without a word */ }
  }
  return hits;
}

module.exports = {
  id: 'skill-rename-notice',
  title: 'Flag user files that still name a renamed skill (report-only)',
  RENAMED_SKILLS,
  REMOVED_SKILLS,

  detect() { return true; },   // always runs; apply never modifies anything

  apply(ctx) {
    try {
      if (process.env.AGENTEX_M14_FORCE_ERROR) throw new Error(process.env.AGENTEX_M14_FORCE_ERROR);
      for (const rename of RENAMED_SKILLS) {
        const hits = scan(ctx.projectRoot, rename);
        if (!hits.length) continue;
        const shown = hits.slice(0, SHOWN).join(', ');
        const more = hits.length > SHOWN ? ` (+${hits.length - SHOWN} more)` : '';
        ctx.report.flag(`skill renamed — ${rename.from} is now ${rename.to} (no alias); still named in ${hits.length} file(s): ${shown}${more} — update them by hand; nothing was changed`);
      }
      for (const gone of REMOVED_SKILLS) {
        const hits = scan(ctx.projectRoot, { from: gone.name });
        if (!hits.length) continue;
        const shown = hits.slice(0, SHOWN).join(', ');
        const more = hits.length > SHOWN ? ` (+${hits.length - SHOWN} more)` : '';
        ctx.report.flag(`skill removed — ${gone.name} is gone (no replacement); still named in ${hits.length} file(s): ${shown}${more} — update them by hand; nothing was changed`);
      }
    } catch (e) {
      try { ctx.report.flag(`skill rename check did not run — ${String((e && e.message) || e).split('\n')[0]}`); } catch { /* never throws */ }
    }
  },
};
