#!/usr/bin/env node
'use strict';
// Release — the file changes of one plugin release, as the maintainer made them by hand:
// fold changelog.d/ into CHANGELOG.md, bump .claude-plugin/plugin.json and the README
// version badge. Used by .github/workflows/release.yml when a PR labelled release:patch,
// release:minor or release:major is merged; runs the same way locally. Maintainer tooling —
// never shipped (scripts/hosts/build_host.js COMMON_EXCLUDES drops scripts/dev).
//
//   node scripts/dev/release.js --bump <patch|minor|major> [--date YYYY-MM-DD] [--dry-run] [--root <dir>]
//   node scripts/dev/release.js --marketplace <marketplace.json> --version <X.Y.Z> [--plugin agentex] [--dry-run]
//
// --bump reads the version from plugin.json, computes the next one, and checks everything
// (fragments valid, something to assemble, the README badge present) before writing
// anything; a failed check writes nothing. --marketplace sets plugins[<plugin>].version in a
// marketplace listing (the elgazzar-plugins repo) and nothing else.
//
// Output: exactly ONE JSON line on stdout; a short human summary on stderr.
// Exit 0 ok · 1 a changelog fragment is invalid · 2 usage error or a failed check.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const LEVELS = ['patch', 'minor', 'major'];
const VERSION = /^\d+\.\d+\.\d+$/;
const BADGE = /(img\.shields\.io\/badge\/version-)(\d+\.\d+\.\d+)(-)/;
const USAGE = 'usage: release.js (--bump <patch|minor|major> [--date YYYY-MM-DD] | --marketplace <file> --version <X.Y.Z> [--plugin <name>]) [--dry-run] [--root <dir>]';

function emit(result, code, human) {
  console.log(JSON.stringify(result));
  if (human) console.error(human);
  return code;
}
const fail = (message, code = 2) => Object.assign(new Error(message), { code });

function next(version, level) {
  if (!VERSION.test(version)) throw fail(`plugin.json version "${version}" is not X.Y.Z`);
  const [major, minor, patch] = version.split('.').map(Number);
  if (level === 'major') return `${major + 1}.0.0`;
  if (level === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function parseArgs(argv) {
  const a = { level: null, marketplace: null, version: null, plugin: 'agentex', date: null, dryRun: false,
    root: path.resolve(__dirname, '..', '..') };
  const value = (k, i) => {
    const v = argv[i];
    if (v === undefined) throw fail(`${k} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--bump') a.level = value(k, ++i);
    else if (k === '--marketplace') a.marketplace = path.resolve(value(k, ++i));
    else if (k === '--version') a.version = value(k, ++i);
    else if (k === '--plugin') a.plugin = value(k, ++i);
    else if (k === '--date') a.date = value(k, ++i);
    else if (k === '--root') a.root = path.resolve(value(k, ++i));
    else if (k === '--dry-run') a.dryRun = true;
    else throw fail(`unknown argument: ${k}`);
  }
  if (!!a.level === !!a.marketplace) throw fail('give one of --bump or --marketplace');
  if (a.level && !LEVELS.includes(a.level)) throw fail(`--bump must be one of ${LEVELS.join(', ')}, not "${a.level}"`);
  if (a.marketplace && !VERSION.test(a.version || '')) throw fail('--marketplace needs --version X.Y.Z');
  if (a.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw fail(`"${a.date}" is not a date (YYYY-MM-DD)`);
  return a;
}

// Writes through a temp file so a crash never leaves a half-written file.
function write(file, text) {
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

// The JSON text with one "version" value changed, everything else byte-for-byte kept.
function setJsonVersion(text, from, to, where) {
  const re = new RegExp(`("version"\\s*:\\s*")${from.replace(/\./g, '\\.')}(")`);
  if (!re.test(text)) throw fail(`${where}: "version": "${from}" not found`);
  return text.replace(re, `$1${to}$2`);
}

function changelog(a, version, dryRun) {
  const args = [path.join(__dirname, 'changelog.js'), '--assemble', version, '--root', a.root];
  if (a.date) args.push('--date', a.date);
  if (dryRun) args.push('--dry-run');
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  const out = r.stdout.trim();
  const json = out ? JSON.parse(out) : { ok: false, error: r.stderr.trim() || 'changelog.js printed nothing' };
  if (r.status !== 0) {
    const why = json.error || (json.errors || []).map((e) => `${e.file}: ${e.error}`).join('; ');
    throw fail(`changelog: ${why}`, r.status === 1 ? 1 : 2);
  }
  return json;
}

function bump(a) {
  const pluginFile = path.join(a.root, '.claude-plugin', 'plugin.json');
  const readmeFile = path.join(a.root, 'README.md');
  if (!fs.existsSync(pluginFile)) throw fail(`${pluginFile} not found`);
  if (!fs.existsSync(readmeFile)) throw fail(`${readmeFile} not found`);
  const pluginText = fs.readFileSync(pluginFile, 'utf8');
  const from = JSON.parse(pluginText).version;
  const to = next(from, a.level);

  // Every check first; nothing is written until all pass.
  const readme = fs.readFileSync(readmeFile, 'utf8');
  const badge = readme.match(BADGE);
  if (!badge) throw fail('README.md: version badge (img.shields.io/badge/version-X.Y.Z-…) not found');
  if (badge[2] !== from) throw fail(`README.md badge says ${badge[2]} but plugin.json says ${from}`);
  const pluginNew = setJsonVersion(pluginText, from, to, 'plugin.json');
  const preview = changelog(a, to, true);

  const result = { ok: true, mode: 'bump', level: a.level, from, to, date: preview.date, dryRun: a.dryRun,
    fragments: preview.files, section: preview.section,
    files: ['CHANGELOG.md', '.claude-plugin/plugin.json', 'README.md', ...preview.files] };
  if (a.dryRun) return emit(result, 0, `release: dry run, nothing written (${from} → ${to})`);

  changelog(a, to, false);
  write(pluginFile, pluginNew);
  write(readmeFile, readme.replace(BADGE, `$1${to}$3`));
  return emit(result, 0, `release: ${from} → ${to} (${preview.files.length} fragment(s))`);
}

function marketplace(a) {
  if (!fs.existsSync(a.marketplace)) throw fail(`${a.marketplace} not found`);
  const text = fs.readFileSync(a.marketplace, 'utf8');
  const entry = (JSON.parse(text).plugins || []).find((p) => p.name === a.plugin);
  if (!entry) throw fail(`marketplace: no plugin named "${a.plugin}"`);
  const from = entry.version;
  const result = { ok: true, mode: 'marketplace', plugin: a.plugin, from, to: a.version, dryRun: a.dryRun, changed: from !== a.version };
  if (!result.changed) return emit(result, 0, `release: marketplace already lists ${a.plugin} ${from}`);

  // Change only this plugin's "version": find its "name" line, then the first "version" after it.
  const at = text.search(new RegExp(`"name"\\s*:\\s*"${a.plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  const head = text.slice(0, at);
  const tail = setJsonVersion(text.slice(at), from, a.version, `marketplace plugin "${a.plugin}"`);
  const updated = head + tail;
  if (JSON.parse(updated).plugins.find((p) => p.name === a.plugin).version !== a.version) {
    throw fail(`marketplace: the version after "${a.plugin}" is not its own; edit it by hand`);
  }
  if (!a.dryRun) write(a.marketplace, updated);
  return emit(result, 0, `release: marketplace ${a.plugin} ${from} → ${a.version}${a.dryRun ? ' (dry run)' : ''}`);
}

function main(argv) {
  try {
    const a = parseArgs(argv);
    return a.level ? bump(a) : marketplace(a);
  } catch (e) {
    if (e.code === undefined) throw e;
    return emit({ ok: false, error: e.message }, e.code, `release: ${e.message}${e.code === 2 && /argument|give one|needs|must be|not a date/.test(e.message) ? `\n${USAGE}` : ''}`);
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { next };
