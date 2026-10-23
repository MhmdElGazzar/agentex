'use strict';
// AgenTeX tracker proposal — what a finished /execute-test run would record on the tracker.
// Pure computation from run-summary.json + the specs it names. It calls no tracker and opens no
// connection: the orchestrator turns the output into the Gate E dry run.
//
// Usage: node tracker_proposal.js --summary <run-dir>/run-summary.json      (run from the project root)
// Prints ONE JSON line:
//   {ok, runDurationMs, stories:[{story, specs, shareMs, hours, records:[{caseId, outcome, scenarios}],
//     notRecorded:[{scenario, status}], unmapped:[{scenario, status}]}], unattributedMs, invalid:[...]}
// or {ok:false, error} with nothing proposed.  Exit: 0 = computed, 2 = refused (usage, unreadable or
// non-v2 summary, a spec missing or unreadable, a scenario naming a caseId its spec does not declare).
//
// Rules:
//   1. Outcome per scenario: passed/warning → Passed, failed → Failed, blocked → Blocked, na → NotApplicable.
//      flaky, notrun, viewMismatch (and any other status) are unsettled: no outcome, listed in notRecorded.
//   2. A case covered by several scenarios: any Failed → Failed; else any unsettled → no outcome;
//      else any Blocked → Blocked; else Passed (NotApplicable only when every scenario is NotApplicable).
//   3. Scenarios without caseIds are listed as unmapped.
//   4. run.durationMs (execution time, human wait excluded; never endedAt − startedAt) is split across
//      the stories in proportion to each story's summed scenario durationMs; scenarios of specs with no
//      valid Story form the unattributed part. Largest-remainder rounding makes the parts sum exactly.
const fs = require('node:fs');
const path = require('node:path');
const { parseTrackerHeaders } = require('./spec_drivers.js');

const OUTCOME = { passed: 'Passed', warning: 'Passed', failed: 'Failed', blocked: 'Blocked', na: 'NotApplicable' };
const HOUR_MS = 3600000;

class Refusal extends Error {}

function aggregate(outcomes) {
  if (outcomes.includes('Failed')) return 'Failed';
  if (outcomes.includes(null)) return null;
  if (outcomes.includes('Blocked')) return 'Blocked';
  return outcomes.every((o) => o === 'NotApplicable') ? 'NotApplicable' : 'Passed';
}

function splitExact(total, weights) {
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (!sumW) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sumW);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) parts[order[k][1]]++;
  return parts;
}

function propose(summaryPath, cwd = process.cwd()) {
  let summary;
  try { summary = JSON.parse(fs.readFileSync(path.resolve(cwd, summaryPath), 'utf8')); }
  catch (e) { throw new Refusal(`run summary unreadable: ${summaryPath}`); }
  if (!summary || summary.schemaVersion !== 2) throw new Refusal('run summary is not schemaVersion 2');
  const runMs = summary.run && summary.run.durationMs;
  if (!Number.isInteger(runMs) || runMs < 0) throw new Refusal('run.durationMs missing');
  const cases = Array.isArray(summary.testCases) ? summary.testCases : [];

  const specInfo = {};
  for (const t of cases) {
    if (!t.spec || specInfo[t.spec]) continue;
    let text;
    try { text = fs.readFileSync(path.resolve(cwd, t.spec), 'utf8'); }
    catch { throw new Refusal(`spec missing or unreadable: ${t.spec}`); }
    specInfo[t.spec] = parseTrackerHeaders(text);
  }
  for (const t of cases) {
    for (const id of t.caseIds || []) {
      if (!t.spec || !specInfo[t.spec].caseIds.includes(String(id))) {
        throw new Refusal(`scenario "${t.name}" names caseId ${id} that its spec does not declare`);
      }
    }
  }

  const invalid = [];
  for (const [spec, info] of Object.entries(specInfo)) for (const i of info.invalid || []) invalid.push({ spec, ...i });

  const byStory = new Map();
  let unattributed = 0;
  for (const t of cases) {
    const story = t.spec && specInfo[t.spec].story;
    const ms = Number.isInteger(t.durationMs) ? t.durationMs : 0;
    if (!story) { unattributed += ms; continue; }
    if (!byStory.has(story)) byStory.set(story, { story, specs: [], ms: 0, scenarios: [] });
    const s = byStory.get(story);
    if (!s.specs.includes(t.spec)) s.specs.push(t.spec);
    s.ms += ms;
    s.scenarios.push(t);
  }
  const list = [...byStory.values()];
  const parts = splitExact(runMs, [...list.map((s) => s.ms), unattributed]);

  const stories = list.map((s, i) => {
    const perCase = new Map();
    const notRecorded = [];
    const unmapped = [];
    for (const t of s.scenarios) {
      const outcome = OUTCOME[t.status] || null;
      if (!outcome) notRecorded.push({ scenario: t.name, status: t.status });
      if (!(t.caseIds || []).length) { unmapped.push({ scenario: t.name, status: t.status }); continue; }
      for (const id of t.caseIds) {
        if (!perCase.has(String(id))) perCase.set(String(id), []);
        perCase.get(String(id)).push({ name: t.name, outcome });
      }
    }
    const records = [];
    for (const [caseId, scs] of perCase) {
      const outcome = aggregate(scs.map((x) => x.outcome));
      if (outcome) records.push({ caseId, outcome, scenarios: scs.map((x) => x.name) });
    }
    return {
      story: s.story, specs: s.specs, shareMs: parts[i], hours: Math.round((parts[i] / HOUR_MS) * 100) / 100,
      records, notRecorded, unmapped,
    };
  });
  return { ok: true, runDurationMs: runMs, stories, unattributedMs: parts[list.length], invalid };
}

function main(argv) {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const i = argv.indexOf('--summary');
  if (i < 0 || !argv[i + 1]) { out({ ok: false, error: 'usage: tracker_proposal.js --summary <run-dir>/run-summary.json' }); return 2; }
  try { out(propose(argv[i + 1])); return 0; }
  catch (e) {
    if (e instanceof Refusal) { out({ ok: false, error: e.message }); return 2; }
    throw e;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { propose, aggregate, splitExact, OUTCOME };
