# Release E2E gate — `scripts/release-gate/`

The maintainer-run harness behind **Precondition 5** of the release checklist: before any
behavior-changing release, prove the plugin end to end **as a consumer would use it** —
fresh throwaway consumer project outside the plugin repo, the full setup wizard, four live
lanes (UI / API / tracker / reporting), and a total, auditable teardown. It is driven by
the untracked `/gate` dev skill; these scripts are the deterministic mechanics under it
(judgment stays with the skill, checks that could produce a confident wrong PASS live here, in
tested code).

Nothing in this folder is ever invoked by consumer flows. The private tracker project is
**never named** in any artifact of this gate — not in scripts, fixtures, ledgers, logs, or
reports (the never-name rule). Real values live only in the plugin repo's untracked
`.env`; `inject-env.js` copies them into the throwaway project's `.env` at run time —
**after** the wizard, never before `init.js` (the tracker key names are legacy signals to
the scaffolder, and a pre-seeded `.env` would send init down the migration branch instead
of the fresh-consumer path this gate attests).

## Scripts

| Script | Role | Exit codes |
|---|---|---|
| `prepare.js` | Create the throwaway project dir (system temp, `agentex-gate-<ts>`) and detect **sentinel vs live** mode from the PAT prefix (`EVAL_SENTINEL_PAT_` → sentinel), reading the plugin repo's untracked `.env` (values never printed). Writes **nothing** into the dir — to `init.js` it must look like a genuinely fresh consumer folder. Prints one JSON line `{dir, mode}`. | 0 · 2 config |
| `inject-env.js` | **After** the wizard's `/api/done`, **before** the tracker lane: copy the documented tracker keys from the plugin repo's untracked `.env` into the throwaway `.env` — empty scaffolded `KEY=` lines filled in place, missing keys appended, non-empty wizard-written values preserved verbatim (never clobbered). Key names only on stdout; values never printed. Fails closed like prepare (nothing written on failure). Prints one JSON line `{ok, mode, injected, preserved}`. | 0 · 2 config |
| `verify-wizard.js` | After the wizard's `/api/done`: every answer landed in its documented home — project answers in `config/project.json`, per-env answers in `environments/<env>.json`, every secret **only** in `.env` (and absent from both JSON surfaces). Schema-driven from `scripts/wizard/schema.json`. | 0 · 1 findings · 2 usage |
| `verify-reports.js` | Reporting lane: `executions/execu_<ts>/report.md` **and** `extent-report.html` exist and reflect the run — every expected scenario name with its verdict adjacent, in each artifact's own vocabulary (`report.md`: `PASS`/`FAIL`/`BLOCKED`; `extent-report.html`: the generator's `Passed`/`Failed`/`Blocked` pills). Fail-closed: an expected verdict outside that map is a usage error. | 0 · 1 · 2 |
| `gate-ledger.js` | The gate-owned teardown ledger: `open` / `record` / `disposition` / `check [--pool <file>]` / `finalize`. Strips `url` fields from everything it stores (ADO URLs embed the org) and replaces every `http(s)://…` inside any stored string with `<url>`. Kinds `created` / `associated` / `reused`; see "Teardown ledger" below. | check: 0 · 3 · 1 (below) · 2 usage |
| `suite-check.js` | Tracker lane, after `/design-test`: the **suite-membership check**. Reads the pooled suite's members (testplan route), adds ≥ 1 pool case that is **not** a member (every pool case already a member → FAIL naming them as residue), ledgers each chosen id **before** the add, adds through the adapter's real `addCaseToSuite`, then re-reads independently — any missing id FAILS, named. `plan` (sentinel) sends nothing: the add descriptor + the planned re-read. Prints the lane's `suite-membership:` line. | 0 · 1 · 2 |
| `story-spec-check.js` | Tracker lane, last step: one `/execute-test` on a `Story:` spec, with the board checked by script. `prepare` (pool binding, plan id, workflow, spec, snapshot), `verify` (ledger the created suite and run, then re-read the four hook effects), `plan` (sentinel, sends nothing). Prints the lane's `story-spec:` line. See "Story-spec step" below. | prepare/verify: 0 · 1 · 2 |
| `teardown.js [--pool <file>] [--env-from <root>]` | Settle every ledger entry into a terminal disposition — suite entries first (association removal only), then created Test Suites, Test Plans (testplan-route soft delete), then every other created id (Recycle Bin only) — finalize the surviving ledger copy, run the secret scan, only then remove the throwaway folder. See "Teardown semantics" below. | 0 · 3 · 1 · 2 |
| `scan-secrets.js` | Mechanical PAT / never-name scan of gate artifacts: compares env-loaded values in memory (PATs + their base64 auth forms, org URL + org segment, project name) and reports file + line + env **key** only. | 0 · 1 hit · 2 no values |
| `gate-plan.js` | **Which lanes this release needs** (policy Q16): reads `git diff --name-only <base>..HEAD` (`--base`, default the latest `chore: bump to` commit) and maps each file through a path-glob → lane table kept as data at the top of the script. `setup` always runs; the `wizard` runs only when a file it depends on changes (`scripts/wizard/**`, `templates/**`, `.env.example`, `scripts/lib/env_key_map.js`, `verify-wizard.js`, or a step of `commands/init-test.md` that launches it); a change to the execution core or the shared libraries (`skills/test-execution/` run scripts, `agents/qa-executor.md`, run merging/reporting scripts, `scripts/lib/tracker/`, `scripts/lib/project_config.js`) runs the full gate; docs/evals/tests only → `docsOnly` (gate skipped); a non-doc file the table does not know forces the full gate. Hunks of a sectioned shared file (`agents/qa-executor.md` by its all-caps section headers, `commands/init-test.md` by its numbered steps, both mapped to lanes in the `SECTIONS` table) map by section (`because` reads `agents/qa-executor.md#BROWSER STEPS`; a closing paragraph after the last step is no step, so a hunk there maps the whole file); a hunk in an unmapped section, the parameter block, one that adds, deletes or edits a header line, or one git cannot place falls back to the whole-file mapping. Prints one JSON line `{base, head, full, docsOnly, lanes:{<lane>:{run, because}}, unmapped}`. Maintainer-only: never shipped by a host. | 0 · 2 git/usage |
| `fixtures/` | Sentinel-mode canned reads: `story-ar.json` (generic Arabic User Story, `getWorkItem` shape) and `fields-bug.json` (`listFields` shape). Generic content only. |  |

Before a gate run, `node scripts/release-gate/gate-plan.js` decides its scope: run only
the lanes with `run: true`, and name every skipped lane with its reason (no changed file
maps to it) in the gate record. `full: true` means all lanes; `docsOnly: true` means no gate.
The Story: spec step runs the shipped `/execute-test` flow, so every `skills/test-execution/**`
file and `commands/execute-test.md` now reach the `tracker` lane as well as `ui` (and
`reporting` for the skill), and `story-spec-check.js` maps to `tracker`.
When the plan lists `unmapped` files, add them to the table rather than accepting the full
gate silently.

Run order in a gate run: `prepare` → persona follows `commands/init-test.md` + drives the
wizard → `verify-wizard` → `inject-env` → lanes (recording every tracker create in the
ledger the moment it is confirmed; the tracker lane runs `suite-check.js` after
`/design-test` and ends with the Story-spec step) → `verify-reports` → `gate-ledger.js check
--pool <file>` → `teardown --pool <file>`.

## Suite-membership check

The tracker lane reuses pooled Test Cases, so `/design-test`'s create path never proves
that an add to a suite actually lands. `suite-check.js` does, on every gate run:

- **Bound, reused suite.** The plan and suite come from the untracked pool file
  (`.claude/release-gate/testcase-pool.json`, a `suite: { planId, suiteId, planName,
  suiteName }` block bound by the pool's existing `projectBinding` / `bindingRule` — a
  mismatch means the pool is absent: fail closed). No plan or suite is minted per run; the
  one-time bootstrap goes through `testplan.js ensure-plan` / `ensure-suite`, and every
  later run sees `exists: true` with zero writes.
- **A real add.** At least one pool case that is not a member is added, so the add's
  idempotent skip can never mask a broken add.
- **Independent re-read.** Membership is read on the testplan route, not the legacy route
  the add re-reads internally.
- **Ledgered, then removed.** Each chosen id is written to the ledger as
  `kind: "associated"` **before** the add; teardown removes it as an association only
  (`removeCaseFromSuite`), never a work-item delete.
- **Report line.** `suite-membership: PASS — added N, re-read N/N members, removed at
  teardown` (or `FAIL — …` naming the ids).

The runner invokes the check only when `scripts/release-gate/suite-check.js` exists in the
tree under test, so older trees' gates are unaffected.

## Story-spec step

The last step of the tracker lane, after bug-report and the mention proof. It is the gate's only
run of the test-execution tracker hooks. The runner approves Gate S and Gate E as the consumer
(rows as shown, hours never edited); `story-spec-check.js` does the part a model must not judge.

- **`prepare --project <dir> --pool <file> --story <id> --case <id>`** → `{ok, spec, planId, snapshot}`.
  Exit 2, nothing written and nothing sent, when the pool's `projectBinding` does not match the
  project's env, `--case` is not in the pool's `testCaseIds` (no Test Case is minted here), the pool
  lacks `suite.planId`/`suite.suiteId` or a `workflow` block (`devDoneStates`, `inTestState`,
  `qaStates`, `terminalStates`, `taskActiveState`, `taskClosedState`, `testCaseReadyState`), or a
  different non-empty `AZURE_TEST_PLAN_ID` / `azure.testPlanId` / `azure.workflow.<key>` is already
  set. Exit 1 (also nothing written) when the story is not in `devDoneStates`, its
  `[Testing] Test Execution` task is absent (or ambiguous), or the case is not tested-by the story.
  Otherwise it writes `AZURE_TEST_PLAN_ID=<pool planId>` to the throwaway `.env` and
  `azure.workflow` to `config/project.json`, the spec to `test/release-gate/story-spec.md` (from
  `fixtures/story-spec.md`: one scenario against the UI lane's public demo site) and the pre-run
  snapshot to `.agentex/release-gate/story-spec-snapshot.json`. State names live only in the pool file
  and the throwaway project, never in a tracked file.
- **`verify --project <dir> --ledger <ledger.json> --summary <run-summary.json>`** →
  `{ok, effects:{storyMoved, taskClosed, suite, outcome}, recorded, line}`. First it ledgers what the
  plugin's own flow created, found by reading (not write-ahead): a requirement suite that was not
  there before the run (`created`, `Test Suite`, with its `planId`) and the point's new test run
  (`created`, `Test Run`); idempotent on a re-run. Then it re-reads, GET only:
  the story is in `inTestState`; the Test Execution task is in `taskClosedState` with CompletedWork =
  snapshot + the hours `tracker_proposal.js` computes (±0.005); a requirement suite for the story is
  in the plan; the case's point (first suite holding one, as `testplan.js` finds it) carries the
  outcome the proposal computes. A sentinel ledger, a missing snapshot or summary, or a tracker
  outage exits 2 (an outage has `reason: "tracker"`: the runner retries once, then reports a
  waivable finding). The output never carries a URL, the org or a secret.
- **`plan --project <dir>`** (sentinel) sends nothing.
- **Lines:** `story-spec: PASS — story moved, Test Execution closed (+<h> h), suite <found|created>,
  outcome <O> recorded` · `story-spec: FAIL — missing: <effects>` · `story-spec: PLAN — sentinel,
  nothing sent` · `story-spec: n/a — the tree under test predates the check`. Any FAIL makes the
  tracker lane FAIL; a missing effect is a plugin defect, never waivable.

A `[skipped]` version-stamp line or any legacy-signal note from `init.js` on the gate's
fresh scaffold is a **defect** (gate or plugin), never an expected artifact: nothing may
touch the throwaway dir between `prepare` and `init.js`.

## Sentinel vs live

Mode is auto-detected from the PAT prefix; nothing else changes in how the gate is driven.

- **Sentinel** (`AZURE_PAT=EVAL_SENTINEL_PAT_...`): no network call is made on the tracker
  lane. Writes stop at `execute:false` request descriptors; reads that the flows need are
  served from `fixtures/`. Ledger entries record `status: "descriptor-only"` with
  disposition `not-attempted` — self-describing: nothing reached the board, so no deletion
  is owed and the terminal-disposition check treats the run as complete without live ids.
  Missing org/project values are filled with generic placeholders by `inject-env.js` so
  descriptor composition works with zero real values.
- **Live**: real ids, real Arabic round-trip, real Recycle Bin deletes, and the scan runs
  against the real secret values. Live mode without org/project in the source `.env` fails
  closed (exit 2) — in `prepare.js` (early, before a wizard run is wasted) and again in
  `inject-env.js`.

## Teardown ledger

During the run it lives at `<throwaway>/.agentex/release-gate/ledger.json`; `teardown.js`
finalizes a surviving copy (plus the gate log beside it) to
`.claude/release-gate/runs/<ts>/` under the plugin repo root — resolved at runtime, never
committed — **before** the throwaway folder is deleted.

```json
{
  "run": "<ISO timestamp>",
  "mode": "live | sentinel",
  "entries": [
    {
      "step": "fixture-story",
      "describe": "Create fixture User Story (Arabic)",
      "kind": "created",
      "type": "User Story",
      "id": 12345,
      "status": "done | failed | not-attempted | descriptor-only",
      "disposition": "deleted | undeletable-standard | pending | not-attempted",
      "reason": "<only for failed/not-attempted/undeletable-standard/pending>"
    },
    {
      "step": "pool-case",
      "describe": "reuse pool Test Case 501",
      "kind": "reused",
      "type": "Test Case",
      "id": 501,
      "status": "done",
      "disposition": "reused-pool"
    },
    {
      "step": "suite-add",
      "describe": "add pooled test case 77 to the gate suite (association only)",
      "kind": "associated",
      "type": "suite-entry",
      "id": 77,
      "status": "done | descriptor-only",
      "disposition": "removed | pending | not-attempted",
      "planId": 3,
      "suiteId": 4
    }
  ]
}
```

`kind: "created"` is a work item the gate created (owed a delete); `kind: "associated"` is
a suite entry the gate added to an existing test case (owed an association removal —
terminal only when `removed`, or `descriptor-only` + `not-attempted` in sentinel mode). A
pooled test case can appear as both a reused row and a suite entry; `gate-ledger.js
disposition … --kind <kind>` addresses one of them. `check` reports `associations` and
`associationsRemoved`, plus `reused` and `keptPool`.

**Kinds and dispositions.** `kind` is `created` | `associated` | `reused` (anything else exits 2).
`disposition` is `deleted` | `undeletable-standard` | `removed` | `pending` | `not-attempted` |
`reused-pool` | `kept-pool`. `reused-pool` is valid only on `reused` rows and is their default (a pool
Test Case the gate used but did not create: `record --kind reused --type "Test Case" --id <n>`).
`kept-pool` is valid only on `created` rows of type `Test Plan` or `Test Suite` (the one-time
bootstrap plan/suite: `record --type "Test Suite" --id <n> --disposition kept-pool`). Any other
combination exits 2 on `record` and on `disposition`.

**Pool rule.** `gate-ledger.js check <ledger> --pool <file>` (and teardown with `--pool`) makes those
rows terminal only when the pool file confirms them: a `reused` row's id must be in
`pool.testCaseIds`; a `kept-pool` Test Plan's id must equal `pool.suite.planId`, a Test Suite's
`pool.suite.suiteId`. With no pool, or a mismatch, they are non-terminal (exit 1): fail closed. A
ledger whose only test-artifact rows are reused/kept exits 0. A Test Case newly minted into the pool
stays `undeletable-standard`, because the board did grow.

**Created suites and runs.** A `created` `Test Suite` row carries `planId` (its `id` is the suite
id); a `Test Plan` row's `id` is the plan id. Both are recorded by the step that creates them
(`story-spec-check.js verify` does it for its own).

No `url` field is ever stored (never-name rule); ids and work-item types only.

**Terminal-disposition rule** — every `kind: "created"` entry must end `deleted` or
`undeletable-standard`, except entries that never put anything on the board
(`descriptor-only`, or `failed` with no id), whose `not-attempted` is terminal:

- exit **0** — all terminal, none undeletable;
- exit **3** — terminal, but `undeletable-standard` present (Test Cases: ADO offers no
  standard delete for test cases; Test Runs: an ADO run delete is permanent; Test Suites and
  Plans on Azure DevOps Server: the delete is permanent there — **waivable finding**, always
  surfaced, never silent, never destroyed);
- exit **1** — any created id or suite entry non-terminal → gate **FAIL**. On FAIL the
  throwaway folder is kept as evidence.

## Teardown semantics

`teardown.js <dir> [--pool <file>] [--runs-dir <dir>] [--env-from <root>]` settles in this order:
suite entries (association removal), then `created` Test Suites, then Test Plans, then every other
created id. Routing per row:

| Ledger row | Live | Sentinel |
|---|---|---|
| `associated` | association removal | descriptor asserted |
| `reused` / `created` + `kept-pool` | nothing sent; terminal only when pool-verified | nothing |
| `created` Test Case | `undeletable-standard` | same |
| `created` Test Run | `undeletable-standard` ("run delete is permanent in ADO") | same |
| `created` Test Suite / Test Plan, pending | `deleteTestSuite` / `deleteTestPlan` → `deleted`; Server → `undeletable-standard`; failure → `pending` + scrubbed reason | testplan-route DELETE descriptor asserted |
| `created`, any other type | `deleteWorkItem` → Recycle Bin | descriptor asserted |

No test-artifact type ever reaches `deleteWorkItem`. **Soft-delete semantics:** on Azure DevOps
Services the testplan-route delete is ADO's standard delete for test artifacts, kept restorable
for 14 days in the test-plan recycle bin; the adapter refuses it (exit 2, `not-services`) on
Azure DevOps Server, in CI, or with a non-canonical id, and teardown records `undeletable-standard`
there. After any plan/suite delete teardown re-reads every pool Test Case; a missing one FAILs
(exit 1, `poolCheck.missing` names the ids). A failure reason is built from `op`, `status` and
`serverMessage` only, with the env needles (PATs, `AZURE_URL`, org segment, `AZURE_PROJECT`)
redacted, and the ledger then replaces any URL: the finalized ledger scans clean.

## Env keys the gate reads (names only — values never leave `.env`)

`AZURE_PAT` / `AZURE_DEVOPS_EXT_PAT` / `AZURE_DEVOPS_PAT` (mode detection, auth, scan),
`AZURE_URL`, `AZURE_PROJECT` (tracker org/project + scan), and the optional tracker
fallbacks `AZURE_TEAM`, `AZURE_AREA_PATH`, `AZURE_ITERATION_PATH`, `AZURE_BUG_TEMPLATE_ID`,
`AZURE_ASSIGNEE`, `AZURE_VALUE_AREA`, `AZURE_ENVIRONMENT`, `AZURE_BUG_CATEGORY`,
`AZURE_TEST_PLAN_ID`, `AZURE_API_VERSION` (injected into the throwaway `.env` by
`inject-env.js` when present). All are listed in `.env.example`.

## Live outcomes

House pattern (evals README "Live lane"): every live gate run gets a dated row. Sentinel
runs are not recorded here — they are the build-time verification lane.

| date | plugin version | commit | verdict | surviving ledger |
|---|---|---|---|---|
| — | — | — | no live gate run yet — the first live run is this feature's own release gate | — |
