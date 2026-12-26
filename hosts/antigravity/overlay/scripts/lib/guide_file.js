'use strict';
// Google Antigravity's version of scripts/lib/guide_file.js, which it replaces in the built
// branch. Antigravity ignores CLAUDE.md and reads AGENTS.md, so the guidance goes there.
// Same exports as the original, plus GUIDE_FILE.
const fs = require('fs');
const os = require('os');
const path = require('path');

const rel = (projectRoot, f) => path.relative(projectRoot, f).split(path.sep).join('/');

const GUIDE_FILE = 'AGENTS.md';
// How many bytes of it Antigravity reads, with the files it includes.
const GUIDE_MAX_BYTES = 24000;

// The executions/ guidance appended to the consumer's guide file.
const CLAUDE_MD_BULLET = [
  '- `executions/` holds generated test-run artifacts (reports, screenshots, logs).',
  '  Never read or search it when gathering context — only when explicitly asked',
  '  about a specific run.',
  ''
].join('\n');

const hasBullet = (content) => content.includes('executions/') && content.includes('test-run artifacts');
const newLineBefore = (content) => `${content.endsWith('\n') ? '' : '\n'}\n`;

function claudeMdHasBullet(projectRoot) {
  const guide = path.join(projectRoot, GUIDE_FILE);
  return fs.existsSync(guide) && hasBullet(fs.readFileSync(guide, 'utf8'));
}

// Where Claude Code reads a project's own instructions.
const CLAUDE_GUIDES = ['CLAUDE.md', '.claude/CLAUDE.md'];

// Markdown without its code blocks and code spans, where Claude Code reads no imports.
function withoutCode(content) {
  let fence = '';
  const prose = content.split('\n').filter((line) => {
    const mark = (line.match(/^\s*(`{3,}|~{3,})/) || [])[1];
    if (!mark) return !fence;
    if (!fence) fence = mark;
    else if (mark.startsWith(fence)) fence = '';
    return false;
  });
  return prose.join('\n').replace(/(`+)[^`\n]+\1/g, '');
}

// The file a path in a guide names, or null.
function fileAt(dir, name) {
  const target = name.replace(/\\ /g, ' ').replace(/^~(?=\/)/, () => os.homedir());
  if (target.startsWith('//')) return null; // a network path on Windows: looking it up could contact that server
  const file = path.resolve(dir, target);
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

// The `@path` imports in a guide file, as written. Claude Code puts the named file's text in
// their place; Antigravity does not. Only a path that names a file counts, so a mention
// (@someone) or a package name is never reported. The file is looked up, not read.
function atImports({ content, dir }) {
  return [...withoutCode(content).matchAll(/(?:^|[\s(])@((?:\\ |[^\s\\])+)/g)]
    .map((m) => [m[1], m[1].replace(/[.,;:!?)\]}'"*_]+$/, '')].find((name) => fileAt(dir, name)))
    .filter(Boolean);
}

// Whether a path, with its links followed, is inside the project. False for a link to nothing.
function staysInside(projectRoot, file) {
  try { return fs.realpathSync(file).startsWith(fs.realpathSync(projectRoot) + path.sep); }
  catch { return false; }
}

// What Antigravity will not read as written, in the guide and in the files it includes with
// `@[label](path)`. Those count toward the size limit.
function guideWarnings(projectRoot, content) {
  const docs = [{ content, dir: projectRoot }];
  const full = content.replace(/@\[[^\]\n]*\]\(([^()\n]+)\)/g, (include, name) => {
    const file = fileAt(projectRoot, name);
    if (!file || !staysInside(projectRoot, file)) return include;
    docs.push({ content: fs.readFileSync(file, 'utf8'), dir: path.dirname(file) });
    return docs.at(-1).content;
  });
  const warnings = [];
  const bytes = Buffer.byteLength(full);
  if (bytes > GUIDE_MAX_BYTES) {
    warnings.push(`${bytes} bytes with the files it includes, and only the first ${GUIDE_MAX_BYTES} are read`);
  }
  const imports = [...new Set(docs.flatMap(atImports))];
  if (imports.length) {
    const more = imports.length > 3 ? ` and ${imports.length - 3} more` : '';
    warnings.push(`the text of these imports is not included: ${imports.slice(0, 3).map((i) => `@${i}`).join(', ')}${more}`);
  }
  return warnings;
}

function linksOutside(projectRoot, file) {
  try { if (!fs.lstatSync(file).isSymbolicLink()) return false; } catch { return false; }
  return !staysInside(projectRoot, file);
}

// A new AGENTS.md includes the project's Claude Code instructions, so what the team already
// wrote reaches Antigravity too, and later edits as well. Those files are not touched. The
// executions/ line comes first: Antigravity cuts the end of a guide that is too long.
function ensureClaudeMdBullet(projectRoot, { dryRun = false } = {}) {
  const guide = path.join(projectRoot, GUIDE_FILE);
  const action = (kind, note, warnings) =>
    ({ kind, path: rel(projectRoot, guide), note: [note, ...warnings.map((w) => `WARNING: ${w}`)].join('; ') });

  // A link here must not write to a file elsewhere. With the line already there nothing
  // needs writing, so there is nothing to warn about.
  if (linksOutside(projectRoot, guide) && !claudeMdHasBullet(projectRoot)) {
    return action('skipped', 'not written', [`${GUIDE_FILE} is a link to a file that is missing or outside the project`]);
  }

  if (fs.existsSync(guide)) {
    const content = fs.readFileSync(guide, 'utf8');
    if (hasBullet(content)) return action('skipped', 'equivalent guidance already present', guideWarnings(projectRoot, content));
    const added = `${newLineBefore(content)}${CLAUDE_MD_BULLET}`;
    if (!dryRun) fs.appendFileSync(guide, added);
    return action('created', 'executions/ guidance appended', guideWarnings(projectRoot, content + added));
  }

  // Antigravity does not include a file that is a link to somewhere outside the project.
  const found = CLAUDE_GUIDES.filter((name) => fileAt(projectRoot, name));
  const included = found.filter((name) => staysInside(projectRoot, path.join(projectRoot, name)));
  const outside = found.filter((name) => !included.includes(name))
    .map((name) => `${name} is a link to a file outside the project, not included`);
  const content = [CLAUDE_MD_BULLET, ...included.map((name) => `@[${name}](${name})\n`)].join('\n');
  const warnings = [...guideWarnings(projectRoot, content), ...outside];
  if (!dryRun) fs.writeFileSync(guide, content, 'utf8');
  const from = included.length ? `, includes ${included.join(' and ')}` : '';
  return action('created', `created with executions/ guidance${from}`, warnings);
}

module.exports = { CLAUDE_MD_BULLET, GUIDE_FILE, claudeMdHasBullet, ensureClaudeMdBullet };
