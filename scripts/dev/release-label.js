#!/usr/bin/env node
'use strict';
// Release label — keeps a PR's one release label and the ticked box in the PR template's
// "Release" list in step, whichever of the two the author changed last. Used by
// .github/workflows/release-label.yml, which then applies what this prints. Maintainer
// tooling — never shipped (scripts/hosts/build_host.js COMMON_EXCLUDES drops scripts/dev).
//
//   EVENT=<action> EVENT_LABEL=<label> PR_BODY="<body>" LABELS='["bug","release:minor"]' \
//     node scripts/dev/release-label.js
//
// The last change wins:
//   - a release label added by hand (EVENT=labeled) → that label; other release labels
//     removed; the box ticked to match;
//   - a release label removed by hand (EVENT=unlabeled) → the one release label left, if
//     any; the box ticked to match (none left → every box unticked, and the check fails);
//   - anything else (opened, edited, …) → the one ticked box; labels set to match. With no
//     box ticked, exactly one release label set by hand counts.
// Two ticked boxes, or no tick and not exactly one release label, fail.
//
// Output: exactly ONE JSON line on stdout — { ok, label, source, add, remove, body } (body is
// the new description, or null when it stays) or { ok: false, error, body }.
// Exit 0 ok · 1 no single release label.
const RELEASE = /^release:(patch|minor|major|none)$/;
const BOX = /^(\s*[-*]\s*\[)([ xX])(\]\s*`?)(release:(?:patch|minor|major|none))\b/gm;
const TELL = 'Tick exactly one box under "Release" in the PR description, or set exactly one release:* label.';

const ticked = (body) => [...new Set([...String(body || '').matchAll(BOX)]
  .filter((m) => m[2] !== ' ').map((m) => m[4]))];

// The body with only `label`'s box ticked (null label: none ticked); null when nothing changes.
function retick(body, label) {
  const text = String(body || '');
  const next = text.replace(BOX, (all, a, _mark, b, name) => `${a}${name === label ? 'x' : ' '}${b}${name}`);
  return next === text ? null : next;
}

function decide({ event = '', eventLabel = '', body = '', labels = [] }) {
  const current = labels.filter((l) => RELEASE.test(l));
  const fromLabel = (label) => ({ ok: true, label, source: 'label', add: [], remove: current.filter((l) => l !== label), body: retick(body, label) });

  if (event === 'labeled' && RELEASE.test(eventLabel)) return fromLabel(eventLabel);
  if (event === 'unlabeled' && RELEASE.test(eventLabel)) {
    if (current.length === 1) return fromLabel(current[0]);
    if (!current.length) return { ok: false, error: `The release label ${eventLabel} was removed and none is left. ${TELL}`, body: retick(body, null) };
  }

  const boxes = ticked(body);
  if (boxes.length > 1) return { ok: false, error: `${boxes.length} release boxes are ticked (${boxes.join(', ')}). ${TELL}`, body: null };
  if (boxes.length === 1) {
    const label = boxes[0];
    return { ok: true, label, source: 'template', add: current.includes(label) ? [] : [label], remove: current.filter((l) => l !== label), body: null };
  }
  if (current.length === 1) return fromLabel(current[0]);
  const what = current.length ? `${current.length} release labels (${current.join(', ')})` : 'no release box ticked and no release label';
  return { ok: false, error: `This PR has ${what}. ${TELL}`, body: null };
}

if (require.main === module) {
  let labels = [];
  try { labels = JSON.parse(process.env.LABELS || '[]'); } catch { labels = []; }
  const result = decide({ event: process.env.EVENT || '', eventLabel: process.env.EVENT_LABEL || '', body: process.env.PR_BODY || '', labels });
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
}

module.exports = { decide, retick };
