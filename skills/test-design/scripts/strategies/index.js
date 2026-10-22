'use strict';
// strategies/index.js — the test-design strategy registry: ONE static map from
// tracker provider (adapter.name) to its strategy, fail-closed.
//
// Adding a tracker = (a) its adapter under scripts/lib/tracker/adapters/,
// (b) its strategy module here, (c) ONE line in defaultRegistry below — plus its
// conformance fixture (conformance/<provider>.fixture.js; conformance.test.js
// fails for a registered strategy without one). No edit to the create-cases.js
// spine.
//
// ── The TestDesignStrategy contract (every member REQUIRED — REQUIRED_MEMBERS) ──
//   provider                          === adapter.name, the registry key
//   readStory(adapter, id)            `story --id`: today's exact output for this
//     -> { code, out }                provider (the story read, its wording)
//   validate(adapter, spec, args, cwd)  reads + local checks only, ZERO writes;
//     -> { blocked, validation,         every key REQUIRED (the spine asserts it
//          cacheInfo, cacheStale, ctx } and has no defaults); keeps this provider's
//                                       request order. ctx carries what plan and
//                                       intents need, plus ctx.storyRef (the story
//                                       reference reported as created.storyId).
//   plan(adapter, spec, ctx)          the dry-run PlanEntry[] ({step, title,
//     -> PlanEntry[]                  describe, request}); describes, never writes
//   intents(adapter, spec, ctx, created)  the WritePlan intents for --execute; each
//     -> Intent[]                     intent's run pushes {id, url, title} into
//                                     `created`
//   listCases(adapter, storyRef, {fields})  `cases --story`: the cases linked to a
//     -> { story, cases }               story, free reads only. story {id, title,
//                                       url}; each case {id, title, state, type,
//                                       via, url, steps, stepsNote?} (steps parsed
//                                       back from the stored form, null + a note
//                                       when unparsable); never throws on a body it
//                                       cannot parse
//
// get(name) fails closed (exit 2, before any adapter call) for an unregistered
// provider, a strategy missing a required member, or a provider/key mismatch —
// never a fallback to another provider's behavior (invariant 10).

const path = require('node:path');
const generic = require(path.join(__dirname, '..', '..', '..', '..', 'scripts', 'lib', 'tracker', 'registry.js'));

const REQUIRED_MEMBERS = ['provider', 'readStory', 'validate', 'plan', 'intents', 'listCases'];

function createRegistry(map) {
  return generic.createRegistry({ label: 'test-design strategy', requiredMembers: REQUIRED_MEMBERS, map });
}

const ado = require('./ado.js');
const jira = require('./jira.js');

// One line per provider.
const defaultRegistry = createRegistry({
  ado,
  jira,
});

module.exports = { REQUIRED_MEMBERS, createRegistry, defaultRegistry };
