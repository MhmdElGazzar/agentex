'use strict';
// CLAUDE.md, the project file the agent reads its guidance from: the executions/ guidance
// bullet (append-only). Used through scaffold.js. A host that reads another file replaces
// this module in its build (hosts/<name>/overlay/scripts/lib/guide_file.js).
const fs = require('fs');
const path = require('path');

const rel = (projectRoot, f) => path.relative(projectRoot, f).split(path.sep).join('/');

// The executions/ guidance appended to the consumer's CLAUDE.md.
const CLAUDE_MD_BULLET = [
  '- `executions/` holds generated test-run artifacts (reports, screenshots, logs).',
  '  Never read or search it when gathering context — only when explicitly asked',
  '  about a specific run.',
  ''
].join('\n');

function claudeMdHasBullet(projectRoot) {
  const claudeMd = path.join(projectRoot, 'CLAUDE.md');
  if (!fs.existsSync(claudeMd)) return false;
  const content = fs.readFileSync(claudeMd, 'utf8');
  return content.includes('executions/') && content.includes('test-run artifacts');
}

function ensureClaudeMdBullet(projectRoot, { dryRun = false } = {}) {
  const claudeMd = path.join(projectRoot, 'CLAUDE.md');
  if (fs.existsSync(claudeMd)) {
    if (claudeMdHasBullet(projectRoot)) {
      return { kind: 'skipped', path: rel(projectRoot, claudeMd), note: 'equivalent guidance already present' };
    }
    if (!dryRun) {
      const content = fs.readFileSync(claudeMd, 'utf8');
      fs.appendFileSync(claudeMd, `${content.endsWith('\n') ? '' : '\n'}\n${CLAUDE_MD_BULLET}`);
    }
    return { kind: 'created', path: rel(projectRoot, claudeMd), note: 'executions/ guidance appended' };
  }
  if (!dryRun) fs.writeFileSync(claudeMd, CLAUDE_MD_BULLET, 'utf8');
  return { kind: 'created', path: rel(projectRoot, claudeMd), note: 'created with executions/ guidance' };
}

module.exports = { CLAUDE_MD_BULLET, claudeMdHasBullet, ensureClaudeMdBullet };
