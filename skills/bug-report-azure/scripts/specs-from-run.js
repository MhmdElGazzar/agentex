#!/usr/bin/env node
// specs-from-run.js — build draft bug specs for create-bug.js from a finished
// run's run-summary.json, so steps / expected / actual / evidence are never
// retyped by hand. Local only: no tracker access, no network, no secrets.
//
// It copies what the run recorded and NOTHING it would have to guess:
// severity, priority and assignee are left out (the user decides them at the
// one gate). The run's own severity word travels as `runSeverity` so the
// agent can recommend from it. `source` ties each spec to its run + defect id;
// create-bug.js uses it to record the filed key back into the run.
//
// Usage:
//   node specs-from-run.js --run-dir <executions/execu_…> --defects 2,3 | all
//        [--parent <story id/key>] [--out <dir>]
// --out defaults to <run-dir>/bugs/specs (run artifacts, not source).
//
// Output: ONE JSON line. Exit 0 = every requested defect has a spec;
// 2 = nothing usable (bad args, no run-summary, unknown ids, incomplete
// defects); 1 = unexpected. Incomplete defects are listed under `skipped`
// with the missing fields, never filled in.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

const NEEDED = ['title', 'steps', 'expected', 'actual'];

// "1/1/2026 3:00 PM" — the timestamp shape the repro header already uses.
function formatTimestamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  let h = d.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, '0')} ${ampm}`;
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'bug';
}

function run(argv) {
  const args = parseArgs(argv);
  const fail = (message, extra = {}) => ({ code: 2, out: { ok: false, error: { message }, ...extra } });
  if (!args['run-dir'] || args['run-dir'] === true) return fail('--run-dir <executions/execu_…> is required');
  if (!args.defects || args.defects === true) return fail('--defects <ids comma-separated | all> is required');

  const runDir = path.resolve(String(args['run-dir']));
  const summaryFile = path.join(runDir, 'run-summary.json');
  let summary;
  try { summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8')); }
  catch (e) { return fail(`could not read ${summaryFile}: ${e.message}`); }

  const defects = Array.isArray(summary.defects) ? summary.defects : [];
  if (!defects.length) return fail('the run-summary.json has no defects[] to file');

  let wanted;
  if (String(args.defects).trim().toLowerCase() === 'all') wanted = defects;
  else {
    const ids = String(args.defects).split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = ids.filter((id) => !defects.some((d) => String(d.id) === id));
    if (unknown.length) {
      return fail(`no defect with id ${unknown.join(', ')} in this run`, { available: defects.map((d) => ({ id: d.id, title: d.title })) });
    }
    wanted = ids.map((id) => defects.find((d) => String(d.id) === id));
  }

  const r = summary.run || {};
  const env = [r.environment, r.targetUrl ? `(${r.targetUrl})` : null].filter(Boolean).join(' ') || null;
  const cli = r.tools && r.tools['playwright-cli'];
  const testConfig = cli && cli.ok ? `Chromium via playwright-cli ${cli.version || ''}`.trim() : null;
  const timestamp = r.startedAt ? formatTimestamp(r.startedAt) : null;

  const outDir = args.out && args.out !== true ? path.resolve(String(args.out)) : path.join(runDir, 'bugs', 'specs');
  fs.mkdirSync(outDir, { recursive: true });

  const specs = []; const skipped = [];
  for (const d of wanted) {
    const missing = NEEDED.filter((k) => (k === 'steps' ? !(Array.isArray(d.steps) && d.steps.length) : !d[k]));
    if (missing.length) {
      skipped.push({ id: d.id, title: d.title || null, missing, message: `defect ${d.id} lacks ${missing.join(', ')} in run-summary.json — complete it from the report, never invent it` });
      continue;
    }
    const spec = {
      title: d.title,
      summary: d.title,
      steps: d.steps.map(String),
      expected: d.expected,
      actual: d.actual,
      ...(args.parent && args.parent !== true ? { parentStoryId: String(args.parent) } : {}),
      ...(env ? { environment: env } : {}),
      ...(testConfig ? { testConfig } : {}),
      ...(timestamp ? { timestamp } : {}),
      attachments: (Array.isArray(d.evidence) ? d.evidence : []).map((p) => path.resolve(runDir, p)),
      runSeverity: d.severity || null,
      source: { runDir, defectId: d.id },
    };
    const file = path.join(outDir, `bug-${d.id}-${slug(d.title)}.json`);
    fs.writeFileSync(file, `${JSON.stringify(spec, null, 2)}\n`);
    specs.push({ id: d.id, file, title: d.title, runSeverity: spec.runSeverity, attachments: spec.attachments.length });
  }

  const ok = skipped.length === 0;
  return {
    code: ok ? 0 : 2,
    out: {
      ok,
      runDir,
      outDir,
      specs,
      ...(skipped.length ? { skipped } : {}),
      todo: 'set priority, assignedTo (and severity where the tracker needs it) from the gate, plus parentStoryId if not passed — never infer them',
    },
  };
}

module.exports = { run, formatTimestamp };

if (require.main === module) {
  let res;
  try { res = run(process.argv.slice(2)); }
  catch (e) { res = { code: 1, out: { ok: false, error: { message: e.message } } }; }
  console.log(JSON.stringify(res.out));
  process.exitCode = res.code;
}
