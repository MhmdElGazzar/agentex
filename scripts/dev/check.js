#!/usr/bin/env node
'use strict';
// The mechanical half of /check: what changed on this branch, and the cheap proofs for it.
// Maintainer tooling — never shipped (scripts/hosts/build_host.js COMMON_EXCLUDES).
//
//   node scripts/dev/check.js [--base <ref>] [--no-run] [--skip-validate] [--root <dir>]
//
//   --base           the branch to measure against (default main); the merge-base is used,
//                    never the moving tip.
//   --no-run         plan only: list what would run, execute no test.
//   --skip-validate  do not run `claude plugin validate . --strict`.
//
// Runs, in order: scripts/dev/affected.js (the selected script tests and evals, then
// `--run`), scripts/lint_plugin.js (only if the file exists), `claude plugin validate .
// --strict` (only if the claude CLI is on PATH) and scripts/release-gate/gate-plan.js.
// A step that could not run is "NOT RUN" with its reason, never PASS. It does not judge
// prompts: it lists them under needsModelCheck, and the evals to run under evals.selected,
// for the /check skill to prove.
//
// Output: ONE JSON line on stdout {ok, base, mergeBase, changed, buckets, tests, lint,
// validate, gate:{lanes,full,docsOnly}, evals, needsModelCheck}; a short summary on stderr.
// Exit 0 nothing failed · 1 a step failed · 2 usage or git error.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { matcher } = require('../hosts/transforms.js');

const TAIL = 20;
const isTest = matcher(['**/*.test.js']);
const isPrompt = matcher(['skills/**/*.md', 'commands/*.md', 'agents/*.md', 'references/**/*.md']);
const isDocs = matcher(['docs/**', 'README.md', 'CHANGELOG.md', 'changelog.d/**']);
const isScript = (f) => /\.[cm]?js$/.test(f) && !isTest(f) && /(^|\/)scripts\//.test(f);

// Sorts changed files into script · test · prompt · docs · other (each list keeps input order).
function classify(files) {
  const out = { script: [], test: [], prompt: [], docs: [], other: [] };
  for (const f of files) {
    const bucket = isTest(f) ? 'test' : isScript(f) ? 'script' : isPrompt(f) ? 'prompt' : isDocs(f) ? 'docs' : 'other';
    out[bucket].push(f);
  }
  return out;
}

const tail = (text) => text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() !== '').slice(-TAIL).join('\n');
const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const lastJson = (text) => JSON.parse(text.trim().split('\n').filter(Boolean).pop());

function parseArgs(argv) {
  const a = { base: 'main', run: true, validate: true, root: path.resolve(__dirname, '..', '..') };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--no-run') a.run = false;
    else if (k === '--skip-validate') a.validate = false;
    else if (k === '--base' || k === '--root') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      if (k === '--base') a.base = v; else a.root = path.resolve(v);
    } else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

function main(argv) {
  let a;
  try { a = parseArgs(argv); } catch (e) { console.log(JSON.stringify({ error: e.message })); return 2; }
  const script = (rel) => path.join(a.root, rel);

  const mb = sh('git', ['merge-base', a.base, 'HEAD'], a.root);
  if (mb.status !== 0) { console.log(JSON.stringify({ error: `git merge-base ${a.base} HEAD failed: ${tail(mb.stderr)}` })); return 2; }
  const mergeBase = mb.stdout.trim();

  const aff = sh(process.execPath, [script('scripts/dev/affected.js'), '--base', mergeBase, '--json'], a.root);
  if (aff.status !== 0) { console.log(JSON.stringify({ error: `affected.js failed: ${tail(aff.stderr || aff.stdout)}` })); return 2; }
  const affected = lastJson(aff.stdout);

  let tests;
  if (!a.run) tests = { status: 'NOT RUN', reason: '--no-run', selected: affected.tests.selected.length };
  else {
    const r = sh(process.execPath, [script('scripts/dev/affected.js'), '--base', mergeBase, '--run'], a.root);
    tests = { status: r.status === 0 ? 'PASS' : 'FAIL', selected: affected.tests.selected.length, tail: tail(`${r.stdout}\n${r.stderr}`) };
  }

  let lint;
  if (!fs.existsSync(script('scripts/lint_plugin.js'))) lint = { status: 'NOT RUN', reason: 'scripts/lint_plugin.js absent on this branch' };
  else {
    const r = sh(process.execPath, [script('scripts/lint_plugin.js'), '--json'], a.root);
    lint = { status: r.status === 0 ? 'PASS' : 'FAIL', tail: tail(`${r.stdout}\n${r.stderr}`) };
  }

  let validate;
  if (!a.validate) validate = { status: 'NOT RUN', reason: '--skip-validate' };
  else {
    const r = sh('claude', ['plugin', 'validate', '.', '--strict'], a.root);
    validate = r.error ? { status: 'NOT RUN', reason: 'claude CLI not found on PATH' }
      : { status: r.status === 0 ? 'PASS' : 'FAIL', tail: tail(`${r.stdout}\n${r.stderr}`) };
  }

  const gp = sh(process.execPath, [script('scripts/release-gate/gate-plan.js'), '--base', mergeBase], a.root);
  let gate = { lanes: [], full: false, docsOnly: false, error: null };
  if (gp.status === 0) {
    const g = lastJson(gp.stdout);
    gate = { lanes: Object.keys(g.lanes).filter((l) => g.lanes[l].run), full: !!g.full, docsOnly: !!g.docsOnly };
  } else gate.error = tail(gp.stderr || gp.stdout);

  const buckets = classify(affected.changed);
  const ok = [tests, lint, validate].every((s) => s.status !== 'FAIL') && !gate.error;
  const result = {
    ok, base: a.base, mergeBase, changed: affected.changed.length, buckets, tests, lint, validate, gate,
    evals: { selected: affected.evals.selected.map((e) => (typeof e === 'string' ? e : e.case)), descriptionChanged: affected.evals.descriptionChanged },
    needsModelCheck: buckets.prompt,
  };
  console.log(JSON.stringify(result));
  console.error(`check: ${ok ? 'ok' : 'FAILED'} — tests ${tests.status}, lint ${lint.status}, validate ${validate.status}, ` +
    `${buckets.prompt.length} prompt file(s) for the model check, gate lanes: ${gate.lanes.join(', ') || 'none'}`);
  return ok ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { classify, parseArgs };
