#!/usr/bin/env node
'use strict';
// Release label — keeps a PR's one release label and the ticked box in the PR template's
// "Release" list in step, whichever of the two the author changed last. Used by
// .github/workflows/release-label.yml, which then applies what this prints. Maintainer
// tooling — never shipped (scripts/hosts/build_host.js COMMON_EXCLUDES drops scripts/dev).
//
//   EVENT=<action> EVENT_LABEL=<label> node scripts/dev/release-label.js --pr <pr.json> [--added <labels.txt>]
//   node scripts/dev/release-label.js --verify --pr <pr.json>
//
// <pr.json> is `gh pr view <n> --json labels,body` read when the run starts, NOT the event
// payload: runs can queue behind each other, and a payload taken before an earlier run's
// edits is stale (on #46 two stale runs removed the label a third had just set). Without
// --pr, PR_BODY and LABELS (a JSON array of names) come from the environment. <labels.txt>
// lists the label names of the PR's "labeled" events, oldest first, one per line (from the
// issue events API): when more than one release label is on the PR, the one added last wins.
// On #47 release:none and release:patch were added two seconds apart; the run for none saw
// both on the PR and, without that order, kept none.
//
// The last change wins:
//   - a release label added or removed by hand (EVENT=labeled / unlabeled) → of the release
//     labels on the PR now, the one added last; other release labels removed; the box
//     ticked to match (none left → every box unticked, and the check fails);
//   - anything else (opened, edited, …) → the one ticked box; labels set to match. With no
//     box ticked, exactly one release label set by hand counts.
// Two ticked boxes, or no tick and not exactly one release label, fail.
//
// --verify (run after the edits, on a fresh read) passes only when the PR has exactly one
// release label and the ticked box, if the description has the list, is that label.
//
// Output: exactly ONE JSON line on stdout — { ok, label, source, add, remove, body } (body is
// the new description, or null when it stays) or { ok: false, error, body }; --verify:
// { ok, label } or { ok: false, error }.
// Exit 0 ok · 1 no single release label (or, --verify, labels and box out of step) · 2 usage.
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

function decide({ event = '', eventLabel = '', body = '', labels = [], added = [] }) {
  const current = labels.filter((l) => RELEASE.test(l));
  const fromLabel = (label) => ({ ok: true, label, source: 'label', add: [], remove: current.filter((l) => l !== label), body: retick(body, label) });
  // Of the release labels on the PR now, the one added last (the event's own label breaks a tie).
  const newest = () => current.reduce((best, l) => {
    const rank = (x) => [added.lastIndexOf(x), x === eventLabel ? 1 : 0];
    const [a, b] = [rank(l), rank(best)];
    return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]) ? l : best;
  });

  if ((event === 'labeled' || event === 'unlabeled') && RELEASE.test(eventLabel)) {
    if (current.length) return fromLabel(newest());
    return { ok: false, error: `The release label ${eventLabel} was removed and none is left. ${TELL}`, body: retick(body, null) };
  }

  const boxes = ticked(body);
  if (boxes.length > 1) return { ok: false, error: `${boxes.length} release boxes are ticked (${boxes.join(', ')}). ${TELL}`, body: null };
  if (boxes.length === 1) {
    const label = boxes[0];
    return { ok: true, label, source: 'template', add: current.includes(label) ? [] : [label], remove: current.filter((l) => l !== label), body: null };
  }
  if (current.length === 1) return fromLabel(current[0]);
  if (current.length > 1 && added.some((l) => current.includes(l))) return fromLabel(newest());
  const what = current.length ? `${current.length} release labels (${current.join(', ')})` : 'no release box ticked and no release label';
  return { ok: false, error: `This PR has ${what}. ${TELL}`, body: null };
}

function verify({ body = '', labels = [] }) {
  const current = labels.filter((l) => RELEASE.test(l));
  if (current.length !== 1) {
    return { ok: false, error: `After the update the PR has ${current.length ? `${current.length} release labels (${current.join(', ')})` : 'no release label'}. ${TELL}` };
  }
  const listed = [...String(body || '').matchAll(BOX)].length > 0;
  const boxes = ticked(body);
  if (listed && (boxes.length !== 1 || boxes[0] !== current[0])) {
    return { ok: false, error: `The label is ${current[0]} but the ticked box is ${boxes.join(', ') || 'none'}. ${TELL}` };
  }
  return { ok: true, label: current[0] };
}

// The PR as `gh pr view --json labels,body` gives it, or from PR_BODY / LABELS.
function readAdded(argv) {
  const at = argv.indexOf('--added');
  if (at === -1) return [];
  const file = argv[at + 1];
  if (!file) throw new Error('--added needs a file');
  return require('node:fs').readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function readPr(argv) {
  const at = argv.indexOf('--pr');
  if (at !== -1) {
    const file = argv[at + 1];
    if (!file) throw new Error('--pr needs a file');
    const pr = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
    return { body: pr.body || '', labels: (pr.labels || []).map((l) => (typeof l === 'string' ? l : l.name)) };
  }
  let labels = [];
  try { labels = JSON.parse(process.env.LABELS || '[]'); } catch { labels = []; }
  return { body: process.env.PR_BODY || '', labels };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  let pr;
  try { pr = { ...readPr(argv), added: readAdded(argv) }; } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e.message }));
    process.exit(2);
  }
  const result = argv.includes('--verify') ? verify(pr)
    : decide({ event: process.env.EVENT || '', eventLabel: process.env.EVENT_LABEL || '', ...pr });
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
}

module.exports = { decide, retick, verify };
