'use strict';
// m06 claude-md-bullet, Google Antigravity's version: the executions/ guidance bullet in the
// consumer's AGENTS.md. Append-only via guide_file.js: existing user lines are never rewritten.
const { claudeMdHasBullet, ensureClaudeMdBullet, CLAUDE_MD_BULLET, GUIDE_FILE } = require('../lib/guide_file.js');

module.exports = {
  id: 'claude-md-bullet',
  title: `Ensure ${GUIDE_FILE} carries the executions/ guidance bullet`,

  detect(ctx) { return !claudeMdHasBullet(ctx.projectRoot); },

  apply(ctx) {
    const a = ensureClaudeMdBullet(ctx.projectRoot);
    // 'skipped' here: the guide file is a link this may not write through, so the user has to act.
    if (a.kind === 'skipped') {
      const line = CLAUDE_MD_BULLET.trim().replace(/\s+/g, ' ');
      ctx.report.manual(`${a.path} — ${a.note}. Add this line to the file it links to, or replace the link with a real file, then re-run /update-agentex: ${line}`);
    } else ctx.report.migrated(this.id, `${a.path} — ${a.note}`);
  },
};
