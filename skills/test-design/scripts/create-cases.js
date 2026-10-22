#!/usr/bin/env node
// create-cases.js — the test-design flow's mechanics: read a User Story for
// analysis, then validate EVERYTHING first (zero board writes) and — only
// behind --execute — create the Test Cases, one atomic create per case with
// the Steps XML in the body and the Tested-By link inline, behind an exact
// per-write ledger.
//
// Built on the tracker layer (scripts/lib/tracker/): direct ADO REST over
// Node's built-in fetch. No az CLI, no process spawning, zero npm dependencies.
// The PAT is read from .env by the adapter (AZURE_PAT, legacy
// AZURE_DEVOPS_EXT_PAT / AZURE_DEVOPS_PAT) and sent only in the Authorization
// header — never printed, logged, or placed on a command line (invariant 5).
//
// READ (free, no gating):
//   node create-cases.js story --id <id>
//     getWorkItem($expand=all) -> id/type/title/state/iterationPath/areaPath/
//     url/description/acceptanceCriteria (HTML — the agent extracts design
//     links and translation tables itself) + relations.
//
//   node create-cases.js cases --story <id> [--out <file>]
//     the Test Cases / artifacts already linked to the story, steps parsed back
//     from the stored form: {ok, story, count, cases:[{id,title,state,type,via,
//     url,steps}]}. Free — zero writes. --out writes the full JSON (UTF-8) to
//     the file and prints counts only.
//   node create-cases.js settings
//     {ok, testDesign:{approval, independentCoverageCheck}} through
//     getStructured; a malformed value exits 2 naming the key.
//
// DRY RUN (default) — the validation gate behind the skill's ONE approval:
//   node create-cases.js --spec <file.json> [--allow-duplicate] [--refresh-fields]
//     storyId exists and IS a User Story (fails closed); iteration/area are
//     re-read fresh from the story — never trusted from the spec. Per case:
//     title non-empty and unique within the spec; the duplicate-title check
//     (findByTitle) blocks on a hit without --allow-duplicate, and a dup check
//     that cannot complete blocks too (fails CLOSED). Steps are structured
//     JSON — {type: action|validate, text, expected} — and THIS SCRIPT builds
//     the Steps XML (IDs from 2 incrementing by 1, `last` = highest ID,
//     ActionStep's second parameterizedString empty, & < > escaped); the XML
//     travels as a JSON request-body value, so the old file+$STEPS quoting
//     trick and the 8191-char command-line limit are gone. Field existence is
//     validated against the project's field cache (Test Case type merged in
//     additively, --refresh-fields rebuilds), then ONE representative
//     server-side validateOnly create proves the field shape. A server
//     rejection despite a cache pass returns live options + cacheStale:true.
//
// --execute — one WritePlan, one atomic create per case: fields (Title, Steps
//   XML, the story's iteration/area, AssignedTo) + the inline relation
//   Microsoft.VSTS.Common.TestedBy-Reverse -> storyId, which renders on the
//   story as "Tested By ->" the test case. First failure stops; the ledger
//   reports every intended case as done (id + url) or not-done (reason);
//   created IDs are in the JSON even when a later step throws. No auto-retry,
//   no cleanup writes.
//
// Spec JSON shape (written by the agent to .agentex/scratch/cases.json):
//   { "storyId": 12345, "assignee": "qa.engineer@example.com",
//     "cases": [ { "title": "<Persona> || <Feature> || user checks the page UI",
//                  "steps": [ { "type": "action", "text": "…" },
//                             { "type": "validate", "text": "…", "expected": "…" } ] } ] }
//
// Output: ONE JSON line (invariant 9). Exit codes:
//   reads/dry run 0 = ok / plan ready | 2 = blocked/bad usage | 1 = unexpected
//   --execute     0 = every intended write done | 1 = partial/failed (see ledger)
//                 | 2 = refused before any write
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const LIB = path.join(__dirname, '..', '..', '..', 'scripts', 'lib', 'tracker');
const tracker = require(path.join(LIB, 'index.js'));
const { TrackerError } = tracker;
const { WritePlan } = require(path.join(LIB, 'ledger.js'));
const { getStructured } = require(path.join(__dirname, '..', '..', '..', 'scripts', 'lib', 'project_config.js'));
const { defaultRegistry } = require('./strategies/index.js');
const { buildStepsXml, TESTED_BY_LINK } = require('./strategies/ado.js');

// ---- CLI arg parser: --key value / --key=value / --flag ----------------------
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) out[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
        else { out[a.slice(2)] = next; i++; }
      }
    } else out._.push(a);
  }
  return out;
}


const USAGE =
  'usage: create-cases.js story --id <id>' +
  ' | create-cases.js --spec <file.json> [--allow-duplicate] [--refresh-fields] [--execute]' +
  ' | create-cases.js cases --story <id> [--out <file>] | create-cases.js settings';

// ---- spec structural checks (before any read) ---------------------------------
function specShapeErrors(spec) {
  const blocked = [];
  if (spec.storyId === undefined || spec.storyId === null || spec.storyId === '') {
    blocked.push({ reason: 'missing-required-field', field: 'storyId', message: 'spec.storyId is required' });
  }
  if (!Array.isArray(spec.cases) || spec.cases.length === 0) {
    blocked.push({ reason: 'missing-required-field', field: 'cases', message: 'spec.cases must be a non-empty array' });
  }
  return blocked;
}

// What validate() must return — the spine asserts every key and has no defaults.
const VALIDATE_KEYS = ['blocked', 'validation', 'cacheInfo', 'cacheStale', 'ctx'];
function assertValidated(strategy, v) {
  const missing = VALIDATE_KEYS.filter((k) => !v || !(k in v));
  if (missing.length) {
    throw new Error(`test-design strategy '${strategy.provider}' validate() omitted required key(s): ${missing.join(', ')}`);
  }
}

// ---- main ---------------------------------------------------------------------
// Returns { code, out }; prints nothing. opts.fetch is the offline-test seam;
// opts.registry / opts.resolveTracker are the same kind of seam for the strategy
// registry and the tracker resolution (the create-tasks.js precedent).
async function run(argv, { cwd = process.cwd(), fetch, registry = defaultRegistry, resolveTracker = tracker.resolveTracker } = {}) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  const mode = args.execute ? 'executed' : 'plan';
  try {
    if (cmd === 'settings') {
      // The test-design config block, validated — no tracker, no request.
      try { return { code: 0, out: { ok: true, testDesign: getStructured(cwd, 'testDesign') } }; }
      catch (e) { return { code: 2, out: { ok: false, error: { message: e.message } } }; }
    }

    if (cmd === 'cases') {
      // The cases already linked to a story — free reads only, zero writes.
      if (!args.story || args.story === true) return { code: 2, out: { ok: false, error: { message: `--story is required. ${USAGE}` } } };
      const adapter = resolveTracker(cwd, { fetch });
      const { story, cases, ...rest } = await registry.get(adapter.name).listCases(adapter, args.story, {});
      const full = { ok: true, story, count: cases.length, cases, ...rest };
      if (args.out === undefined) return { code: 0, out: full };
      if (typeof args.out !== 'string') return { code: 2, out: { ok: false, error: { message: `--out needs a file path. ${USAGE}` } } };
      const file = path.resolve(cwd, args.out);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(full, null, 2) + '\n', 'utf8');
      return { code: 0, out: { ok: true, out: args.out, count: cases.length } };
    }

    if (cmd === 'story') {
      if (!args.id) return { code: 2, out: { ok: false, error: { message: `--id is required. ${USAGE}` } } };
      const adapter = resolveTracker(cwd, { fetch });
      return await registry.get(adapter.name).readStory(adapter, args.id);
    }

    if (!args.spec) return { code: 2, out: { ok: false, mode, error: { message: `--spec <file.json> is required. ${USAGE}` } } };
    let spec;
    try { spec = JSON.parse(fs.readFileSync(args.spec, 'utf8')); }
    catch (e) { return { code: 2, out: { ok: false, mode, error: { message: `could not read spec: ${e.message}` } } }; }

    const shapeErrors = specShapeErrors(spec);
    if (shapeErrors.length) return { code: 2, out: { ok: false, mode, blocked: shapeErrors } };

    const adapter = resolveTracker(cwd, { fetch });
    const strategy = registry.get(adapter.name);
    const v = await strategy.validate(adapter, spec, args, cwd);
    assertValidated(strategy, v);
    const { blocked, validation, cacheInfo, cacheStale, ctx } = v;
    const cacheOut = cacheInfo
      ? { file: cacheInfo.file, rebuilt: cacheInfo.rebuilt, builtAt: cacheInfo.cache.builtAt, ...(cacheInfo.reason ? { reason: cacheInfo.reason } : {}) }
      : null;

    if (blocked.length) {
      return { code: 2, out: { ok: false, mode, blocked, validation, ...(cacheOut ? { cache: cacheOut } : {}), ...(cacheStale ? { cacheStale: true } : {}) } };
    }

    if (!args.execute) {
      const plan = await strategy.plan(adapter, spec, ctx);
      return { code: 0, out: { ok: true, mode: 'plan', validation, plan, cache: cacheOut } };
    }

    // ---- WRITE PHASE (only past explicit --execute, i.e. past the user's one approval)
    const createdCases = [];
    const intents = strategy.intents(adapter, spec, ctx, createdCases);
    const ledger = await new WritePlan(intents).execute();
    const allDone = ledger.every((l) => l.status === 'done');
    return {
      code: allDone ? 0 : 1,
      out: {
        ok: allDone,
        mode: 'executed',
        ledger,
        // Created IDs are ALWAYS surfaced, even when a later step threw.
        created: { storyId: ctx.storyRef, testCases: createdCases },
        ...(cacheOut ? { cache: cacheOut } : {}),
      },
    };
  } catch (e) {
    if (e instanceof TrackerError) {
      return { code: 1, out: { ok: false, mode, error: { message: e.message, op: e.op, status: e.status, serverMessage: e.serverMessage, ...(e.credentialHint ? { credentialHint: e.credentialHint } : {}) } } };
    }
    return { code: e.exitCode === 2 ? 2 : 1, out: { ok: false, mode, error: { message: e.message } } };
  }
}

module.exports = { run, buildStepsXml, TESTED_BY_LINK };

if (require.main === module) {
  run(process.argv.slice(2)).then(({ code, out }) => {
    console.log(JSON.stringify(out));
    // After a fetch, force-exiting crashes libuv on Windows (open undici handles).
    // Print, set the exit code, and let the event loop drain instead.
    process.exitCode = code;
  });
}
