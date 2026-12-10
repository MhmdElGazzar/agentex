#!/usr/bin/env node
'use strict';
// Release label — decides a PR's one release label from the box ticked in the PR template's
// "Release" list, or from its labels when no box is ticked. Used by
// .github/workflows/release-label.yml, which then sets the labels this prints. Maintainer
// tooling — never shipped (scripts/hosts/build_host.js COMMON_EXCLUDES drops scripts/dev).
//
//   PR_BODY="<body>" LABELS='["bug","release:minor"]' node scripts/dev/release-label.js
//
// A ticked box wins over the labels: the label it names is added and every other release
// label removed. Two ticked boxes, or no tick and not exactly one release label, fail.
//
// Output: exactly ONE JSON line on stdout — { ok, label, source, add, remove } or
// { ok: false, error }. Exit 0 ok · 1 no single release label.
const RELEASE = /^release:(patch|minor|major|none)$/;
const TICKED = /^\s*[-*]\s*\[[xX]\]\s*`?(release:(?:patch|minor|major|none))\b/gm;

function decide({ body = '', labels = [] }) {
  const ticked = [...new Set([...String(body).matchAll(TICKED)].map((m) => m[1]))];
  const current = labels.filter((l) => RELEASE.test(l));
  const tell = 'Tick exactly one box under "Release" in the PR description (or set exactly one release:* label).';
  if (ticked.length > 1) return { ok: false, error: `${ticked.length} release boxes are ticked (${ticked.join(', ')}). ${tell}` };
  if (ticked.length === 1) {
    const label = ticked[0];
    return { ok: true, label, source: 'template', add: current.includes(label) ? [] : [label], remove: current.filter((l) => l !== label) };
  }
  if (current.length === 1) return { ok: true, label: current[0], source: 'label', add: [], remove: [] };
  const what = current.length ? `${current.length} release labels (${current.join(', ')})` : 'no release box ticked and no release label';
  return { ok: false, error: `This PR has ${what}. ${tell}` };
}

if (require.main === module) {
  let labels = [];
  try { labels = JSON.parse(process.env.LABELS || '[]'); } catch { labels = []; }
  const result = decide({ body: process.env.PR_BODY || '', labels });
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
}

module.exports = { decide };
