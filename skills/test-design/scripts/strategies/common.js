'use strict';
// strategies/common.js — what both providers' strategies share: the per-case
// step-structure check (structured JSON steps; every finding at once).
// No provider wording of its own beyond the step messages, which are identical
// on both trackers.

// Per-case step validation — every finding at once; shared by both providers.
function stepsShapeOk(c, blocked) {
  if (!Array.isArray(c.steps) || c.steps.length === 0) {
    blocked.push({ reason: 'bad-steps', title: c.title, message: `"${c.title}": steps must be a non-empty array` });
    return false;
  }
  let ok = true;
  c.steps.forEach((s, i) => {
    if (!s || (s.type !== 'action' && s.type !== 'validate')) {
      blocked.push({ reason: 'bad-steps', title: c.title, message: `"${c.title}": steps[${i}].type must be "action" or "validate"` });
      ok = false;
      return;
    }
    if (typeof s.text !== 'string' || !s.text.trim()) {
      blocked.push({ reason: 'bad-steps', title: c.title, message: `"${c.title}": steps[${i}] has no text` });
      ok = false;
    }
    if (s.type === 'validate' && (typeof s.expected !== 'string' || !s.expected.trim())) {
      blocked.push({ reason: 'bad-steps', title: c.title, message: `"${c.title}": steps[${i}] is a validate step with no expected result` });
      ok = false;
    }
  });
  return ok;
}

module.exports = { stepsShapeOk };
