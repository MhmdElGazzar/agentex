#!/usr/bin/env node
'use strict';
// The mechanical steps of /release, one subcommand each. Every write is off unless --apply is
// given, so the confirmation screen can show exactly what would happen. Maintainer tooling —
// never shipped (scripts/hosts/build_host.js COMMON_EXCLUDES).
//
//   node scripts/dev/release.js preflight [--skip-tests] [--skip-validate]
//   node scripts/dev/release.js bump <X.Y.Z> --headline <text> [--date YYYY-MM-DD] [--trailer <line>] [--apply]
//   node scripts/dev/release.js marketplace <X.Y.Z> --reason <text> [--trailer <line>] [--apply]
//   node scripts/dev/release.js clean [--branches a,b] [--worktrees p,q] [--remote r,s] [--apply]
//   common: [--root <plugin repo>] [--market <marketplace repo>]  (default: <root>/../elgazzar-plugins)
//
//   preflight    read-only: on main, clean tree, `git push --dry-run` in both repos, every test
//                (scripts/run-tests.js), `claude plugin validate . --strict`.
//   bump         the release commit: plugin.json "version", the README badge, and CHANGELOG.md
//                (scripts/dev/changelog.js --assemble folds changelog.d/*.md). Refuses a dirty
//                tree, a branch other than main, a version that is not newer, and a README badge
//                that has drifted from plugin.json. Never edits scripts/wizard/schema.json.
//   marketplace  plugins[0].version in the marketplace repo's .claude-plugin/marketplace.json.
//   clean        `git worktree remove`, `git branch -d` (refuses unmerged) and, only for names
//                given to --remote, `git push origin --delete`. Records each sha. Never -D, never
//                force, never main or the current branch.
//
// Output: ONE JSON line on stdout; a short summary on stderr.
// Exit 0 ok · 1 a check or step failed (the line says which) · 2 usage error.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const tail = (text, n = 12) => text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');
const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const git = (cwd, ...args) => sh('git', args, cwd);
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
class Usage extends Error {}
class Refused extends Error {}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!['preflight', 'bump', 'marketplace', 'clean'].includes(cmd)) throw new Usage(`unknown or missing subcommand: ${cmd || '(none)'}`);
  const a = { cmd, apply: false, skipTests: false, skipValidate: false, root: path.resolve(__dirname, '..', '..'), market: null,
    version: null, headline: null, reason: null, date: null, trailer: null, branches: [], worktrees: [], remote: [] };
  const csv = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (k === '--apply') a.apply = true;
    else if (k === '--skip-tests') a.skipTests = true;
    else if (k === '--skip-validate') a.skipValidate = true;
    else if (['--root', '--market', '--headline', '--reason', '--date', '--trailer', '--branches', '--worktrees', '--remote'].includes(k)) {
      const v = rest[++i];
      if (v === undefined) throw new Usage(`${k} needs a value`);
      if (k === '--root') a.root = path.resolve(v);
      else if (k === '--market') a.market = path.resolve(v);
      else if (['--branches', '--worktrees', '--remote'].includes(k)) a[k.slice(2)] = csv(v);
      else a[k.slice(2)] = v;
    } else if (!k.startsWith('--') && (cmd === 'bump' || cmd === 'marketplace') && a.version === null) a.version = k;
    else throw new Usage(`unknown argument: ${k}`);
  }
  if (!a.market) a.market = path.resolve(a.root, '..', 'elgazzar-plugins');
  if ((cmd === 'bump' || cmd === 'marketplace')) {
    if (!VERSION_RE.test(a.version || '')) throw new Usage(`"${a.version}" is not a version (X.Y.Z)`);
    if (cmd === 'bump' && !a.headline) throw new Usage('bump needs --headline');
    if (cmd === 'marketplace' && !a.reason) throw new Usage('marketplace needs --reason');
  }
  if (a.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Usage(`"${a.date}" is not a date (YYYY-MM-DD)`);
  return a;
}

const branchOf = (dir) => git(dir, 'branch', '--show-current').stdout.trim();
const dirty = (dir) => git(dir, 'status', '--porcelain').stdout.trim() !== '';
function requireCleanMain(dir, label) {
  if (branchOf(dir) !== 'main') throw new Refused(`${label} must be on main (it is on ${branchOf(dir) || 'a detached HEAD'})`);
  if (dirty(dir)) throw new Refused(`${label} has uncommitted changes`);
}
function commit(dir, paths, subject, trailer) {
  const add = git(dir, 'add', '-A', '--', ...paths);
  if (add.status !== 0) throw new Refused(`git add failed: ${tail(add.stderr)}`);
  const c = git(dir, 'commit', '-q', '-m', trailer ? `${subject}\n\n${trailer}` : subject);
  if (c.status !== 0) throw new Refused(`git commit failed: ${tail(c.stderr || c.stdout)}`);
  return git(dir, 'rev-parse', '--short', 'HEAD').stdout.trim();
}

function preflight(a) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, ...(detail ? { detail } : {}) });
  add('on main', branchOf(a.root) === 'main' ? 'PASS' : 'FAIL', branchOf(a.root) || 'detached HEAD');
  add('clean tree', dirty(a.root) ? 'FAIL' : 'PASS');
  const push = (dir) => { const r = git(dir, 'push', '--dry-run', 'origin', 'main'); return r.status === 0 ? ['PASS'] : ['FAIL', tail(r.stderr)]; };
  add('plugin push', ...push(a.root));
  if (fs.existsSync(a.market)) add('marketplace push', ...push(a.market));
  else add('marketplace push', 'FAIL', `marketplace repo not found at ${a.market}`);
  if (a.skipTests) add('every test', 'NOT RUN', '--skip-tests');
  else { const r = sh(process.execPath, [path.join(a.root, 'scripts/run-tests.js')], a.root); add('every test', r.status === 0 ? 'PASS' : 'FAIL', tail(`${r.stdout}\n${r.stderr}`)); }
  if (a.skipValidate) add('plugin validate', 'NOT RUN', '--skip-validate');
  else {
    const r = sh('claude', ['plugin', 'validate', '.', '--strict'], a.root);
    if (r.error) add('plugin validate', 'NOT RUN', 'claude CLI not found on PATH');
    else add('plugin validate', r.status === 0 ? 'PASS' : 'FAIL', tail(`${r.stdout}\n${r.stderr}`));
  }
  const last = git(a.root, 'log', '-1', '--extended-regexp', '--grep=^chore: bump to', '--pretty=%h %s').stdout.trim();
  const ok = checks.every((c) => c.status !== 'FAIL');
  return { ok, checks, lastBump: last || null };
}

function bump(a) {
  requireCleanMain(a.root, 'the plugin repo');
  const pj = path.join(a.root, '.claude-plugin/plugin.json');
  const readme = path.join(a.root, 'README.md');
  const pjText = fs.readFileSync(pj, 'utf8');
  const from = JSON.parse(pjText).version;
  if (!newer(a.version, from)) throw new Refused(`${a.version} is not newer than ${from}`);
  const readmeText = fs.readFileSync(readme, 'utf8');
  const badge = readmeText.match(/badge\/version-(\d+\.\d+\.\d+)-blue/);
  if (!badge) throw new Refused('README.md has no version badge to move');
  if (badge[1] !== from) throw new Refused(`README badge says ${badge[1]} but plugin.json says ${from}: fix the drift first`);
  const date = a.date || today();
  const cl = sh(process.execPath, [path.join(a.root, 'scripts/dev/changelog.js'), '--assemble', a.version, '--date', date, '--root', a.root, ...(a.apply ? [] : ['--dry-run'])], a.root);
  if (cl.status !== 0) throw new Refused(`changelog assemble failed: ${tail(cl.stderr || cl.stdout)}`);
  const result = { applied: a.apply, from, to: a.version, date, files: ['.claude-plugin/plugin.json', 'CHANGELOG.md', 'README.md'] };
  if (!a.apply) return result;
  fs.writeFileSync(pj, pjText.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${a.version}"`));
  fs.writeFileSync(readme, readmeText.replace(/badge\/version-\d+\.\d+\.\d+-blue/, `badge/version-${a.version}-blue`));
  if (!new RegExp(`^## \\[${a.version.replace(/\./g, '\\.')}\\] — ${date}$`, 'm').test(fs.readFileSync(path.join(a.root, 'CHANGELOG.md'), 'utf8'))) {
    throw new Refused('CHANGELOG.md heading is not "## [X.Y.Z] — date" with an em dash after assembling');
  }
  result.commit = commit(a.root, ['.claude-plugin/plugin.json', 'README.md', 'CHANGELOG.md', 'changelog.d'], `chore: bump to ${a.version} (${a.headline})`, a.trailer);
  return result;
}

function marketplace(a) {
  if (!fs.existsSync(a.market)) throw new Refused(`marketplace repo not found at ${a.market}`);
  if (dirty(a.market)) throw new Refused('the marketplace repo has uncommitted changes');
  const file = path.join(a.market, '.claude-plugin/marketplace.json');
  const text = fs.readFileSync(file, 'utf8');
  const from = JSON.parse(text).plugins[0].version;
  if (from === a.version) throw new Refused(`the marketplace already lists ${a.version}`);
  const result = { applied: a.apply, from, to: a.version, file };
  if (!a.apply) return result;
  const at = text.indexOf('"plugins"');
  const head = text.slice(0, at); const rest = text.slice(at);
  fs.writeFileSync(file, head + rest.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${a.version}"`));
  result.commit = commit(a.market, ['.claude-plugin/marketplace.json'], `chore: bump agentex to ${a.version} (${a.reason})`, a.trailer);
  return result;
}

function clean(a) {
  const items = [];
  const current = branchOf(a.root);
  for (const wt of a.worktrees) {
    if (!a.apply) { items.push({ kind: 'worktree', name: wt, status: 'WOULD REMOVE' }); continue; }
    const r = git(a.root, 'worktree', 'remove', wt);
    items.push({ kind: 'worktree', name: wt, status: r.status === 0 ? 'REMOVED' : 'FAILED', ...(r.status === 0 ? {} : { detail: tail(r.stderr) }) });
  }
  for (const b of a.branches) {
    const sha = git(a.root, 'rev-parse', `refs/heads/${b}`).stdout.trim();
    if (b === 'main' || b === current) { items.push({ kind: 'branch', name: b, status: 'REFUSED', detail: 'main and the current branch are never deleted' }); continue; }
    if (!sha) { items.push({ kind: 'branch', name: b, status: 'FAILED', detail: 'no such local branch' }); continue; }
    if (!a.apply) { items.push({ kind: 'branch', name: b, sha, status: 'WOULD DELETE' }); continue; }
    const r = git(a.root, 'branch', '-d', b);
    items.push({ kind: 'branch', name: b, sha, status: r.status === 0 ? 'DELETED' : 'FAILED', ...(r.status === 0 ? {} : { detail: tail(r.stderr) }) });
  }
  for (const b of a.remote) {
    if (b === 'main') { items.push({ kind: 'remote', name: b, status: 'REFUSED', detail: 'main is never deleted' }); continue; }
    if (!a.apply) { items.push({ kind: 'remote', name: b, status: 'WOULD DELETE' }); continue; }
    const r = git(a.root, 'push', 'origin', '--delete', b);
    items.push({ kind: 'remote', name: b, status: r.status === 0 ? 'DELETED' : 'FAILED', ...(r.status === 0 ? {} : { detail: tail(r.stderr) }) });
  }
  return { ok: items.every((i) => !['FAILED', 'REFUSED'].includes(i.status)), applied: a.apply, items };
}

function main(argv) {
  let a;
  try { a = parseArgs(argv); } catch (e) { console.log(JSON.stringify({ error: e.message })); return 2; }
  try {
    const result = { preflight, bump, marketplace, clean }[a.cmd](a);
    const ok = result.ok !== false;
    console.log(JSON.stringify({ ok, cmd: a.cmd, ...result }));
    console.error(`release ${a.cmd}: ${ok ? 'ok' : 'FAILED'}${a.cmd !== 'preflight' && !a.apply ? ' (dry run, pass --apply to write)' : ''}`);
    return ok ? 0 : 1;
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.log(JSON.stringify({ ok: false, cmd: a.cmd, error: e.message }));
    console.error(`release ${a.cmd}: refused: ${e.message}`);
    return 1;
  }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { parseArgs, newer };
