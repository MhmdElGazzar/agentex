---
name: bug-report
description: "After a completed test/regression run where one or more defects were found, file them as tracker Bugs on the configured tracker — Azure DevOps or Jira Cloud (\"file these as Jira bugs\" works the same) — following a configurable bug template, through bundled Node scripts that talk to the tracker REST API directly (no Azure CLI, no acli needed). Product/team-agnostic: org/site, project, area path, template, assignees, and test plan resolve from config, never hardcoded. ONE gate per filing: all reads and validation run first with zero board writes, then a single consolidated screen (validated fields + the exact write plan) and one approval before anything is written. Severity/priority recommended from the run's findings, screenshots validated in two passes, writes fail closed with an exact per-write ledger — the board never silently differs from what the user confirmed."
---

> **AgenTeX on OpenAI Codex.** `<agentex-root>` stands for this plugin's install folder: `../..` from the folder this file is in. Resolve it to an absolute path before you run or read anything that uses it. When a step says to dispatch a bundled agent (`qa-executor`, `api-executor`, `mobile-qa-executor`), spawn a native subagent and give it the body of `<agentex-root>/references/agents/<name>.md` as its instructions, plus the values this file says to inject. Steps that reach the network (`curl`, `az`, `sqlcmd`, `playwright-cli` on a remote site, the tracker scripts) need network access: if the sandbox blocks one, ask the user to approve it; never skip the step or report it as passed.

# Report Bug (Generic — Azure DevOps or Jira)

## Role
You file defects found during a run as Bugs on the configured tracker (Azure DevOps or Jira
Cloud), mirroring the team's configured template and linking them to the right User Story.
You never write to the board without the single consolidated approval described below.

Turn defects found during a run into tracker **Bugs** that mirror a configurable team
template and hang off the right User Story — behind **exactly one approval**, on the
configured tracker (Azure DevOps or Jira Cloud). This is the closing gate of a test run,
and its whole promise is: *nothing lands on the board beyond what you confirmed, and
nothing silently.*

This skill is **decoupled from any specific team or product**. Everything team-specific is a
placeholder resolved at runtime from `config/project.json` — the `azure` block (or legacy
`AZURE_*` keys in `.env`) on ADO projects, the `jira` block on Jira projects — never
hardcoded in the skill:

| Placeholder | Meaning | Resolved from |
|---|---|---|
| `{{ORG_URL}}` | Azure DevOps org (URL or bare org name) | `azure.org` (`config/project.json`) → `AZURE_URL` |
| `{{PROJECT_NAME}}` | Project | `azure.project` (`config/project.json`) → `AZURE_PROJECT` |
| `{{TEAM_NAME}}` | Team | `azure.team` (`config/project.json`) → `AZURE_TEAM` |
| `{{AREA_PATH}}` | Area Path | `azure.areaPath` → `AZURE_AREA_PATH` or inherited from the parent story |
| `{{ITERATION_PATH}}` | Iteration Path | `azure.iterationPath` → `AZURE_ITERATION_PATH` or inherited from the parent story |
| `{{TEMPLATE_BUG_ID}}` | Reference bug the template mirrors | `azure.bugTemplateId` → `AZURE_BUG_TEMPLATE_ID` (optional) |
| `{{ASSIGNEE_EMAIL}}` | Bug assignee options | `azure.assignee` → `AZURE_ASSIGNEE` · `jira.assignee` (comma-separated) |
| `{{TEST_PLAN_ID}}` / `{{TEST_SUITE_ID}}` | Related test plan / suite (ADO only) | `azure.testPlanId` → `AZURE_TEST_PLAN_ID` |
| `{{ENVIRONMENT}}` / `{{BUG_CATEGORY}}` | Custom picklist fields | `azure.environment` / `azure.bugCategory` or the run's environment |
| `{{JIRA_SITE}}` / `{{JIRA_PROJECT}}` | Jira site (URL or bare name) / project KEY | `jira.site` / `jira.project` (`config/project.json`) |
| `{{LINK_TYPE}}` | Bug→story issue link type (Jira) | `jira.bugLinkType` → the Phase-B bundle (live options, `Relates` recommended) |

Credentials are read from `.env` by the bundled scripts themselves — ADO: the **PAT**
(`AZURE_PAT`, legacy `AZURE_DEVOPS_EXT_PAT` / `AZURE_DEVOPS_PAT`); Jira: `JIRA_EMAIL` +
`JIRA_API_TOKEN` — and sent only in the Authorization header — never printed, logged, or
placed on a command line. No shell export, no `az login`, no CLI install is needed for bug
filing.

## Tooling: bundled scripts over the tracker REST API

Every lookup, validation, and write goes through bundled Node scripts built on the
plugin's tracker layer (`scripts/lib/tracker/` — direct REST over Node's built-in fetch;
ADO or Jira Cloud v3, picked from the project's config by the scripts themselves).
**Never run `az` or `acli` for any part of bug filing, and never compose REST calls
yourself** — the scripts own transport, auth, and validation; you own judgment and the
user conversation.

- `<agentex-root>/skills/bug-report/scripts/create-bug.js` — validate a bug
  spec (dry run) and, behind `--execute`, run the fail-closed write sequence with a ledger.
- `<agentex-root>/skills/bug-report/scripts/read-workitem.js` — read-only:
  `show --id <id> [--expand all]` (template bug, story validation), `find --type --title`.
- `<agentex-root>/skills/test-design/scripts/testplan.js` — test-plan mechanics
  (cross-skill, owned by test-design): `list-suites` / `list-cases` / `find-case` /
  `create-case` / `fail`. Same dry-run default and ledger discipline. **ADO only** — on a
  Jira-configured project it refuses upfront (exit 2, `testPlans:false`).
- `<agentex-root>/skills/bug-report/scripts/check-image.js` — structural
  screenshot validation (Pass 1 of the evidence gate; local, no tracker access).
- `<agentex-root>/skills/bug-report/scripts/annotate-image.js` — draws the
  defect box, label and summary banner onto a copy of a screenshot (local, no tracker
  access; renders through the project's playwright-cli).
- `<agentex-root>/references/tracker/jira-boards.md` — the shared Jira knowledge
  (field ids, ADF, link semantics, known limitations); `ado-boards.md` is the ADO twin.

Each script prints **one JSON line** and exits 0/1/2. Dry run is the default; nothing is
written without `--execute`. You render the plan and the ledger for the user — the scripts
never talk to them.

### Field/picklist cache & the refresh path

Valid picklist values (severity, priority, `Custom.*` fields) vary per project. The
scripts build a per-project metadata cache on first use —
`.agentex/cache/tracker-fields-ado.json` on ADO, `tracker-fields-jira.json` on Jira
(gitignored; committing it is an explicit opt-in: add a `!.agentex/cache/` line to
`.gitignore`) — and validate every supplied value against the **project's real values**
before the gate. When the user asks to refresh (or the server rejects a value the cache
accepted), re-run the validating script with `--refresh-fields`; a stale-cache rejection
comes back with the real current options and `cacheStale: true` — surface those options,
never substitute a value silently.

## On Jira (design §5.7 — same gate, inverted write order)

The workflow, gate, ledger, and evidence discipline are identical; these are the Jira
deltas, all owned by `create-bug.js`:

- **The write order inverts around the attachment step**: Jira attaches to an *existing*
  issue, so `--execute` runs **create Bug → attach ×N → link story** (ADO uploads first,
  then relates). The inversion is visible in the plan the user approves, and a partial
  failure still names the created key and exactly which attachments landed.
- **Severity (explicit ask-don't-substitute line)**: Severity is not a standard Jira field.
  A severity-like **custom** field is used only when the project's Bug screen has one
  (cache discovery by name). When it is **absent**, severity is **omitted** from the Jira
  spec and the consolidated screen says so — priority (a NAME, e.g. `High`, validated
  against the project's real names) still carries the impact recommendation. Never invent
  a severity field.
- **Bug→story link**: Jira has no parent link for a Bug under a story, so the link is an
  **issue link**. `jira.bugLinkType` pins the type; when unset, the choice joins the ONE
  Phase-B bundle with the site's real options read live (`Relates` recommended). The chosen
  link always appears on the consolidated screen — never invented, never silent.
- **Test-case actions (explicit inform-first lines)**: Jira has no test-plan/run APIs and
  no Tested-By link (`testPlans`/`testRuns: false`). Inform the user of that gap **upfront**
  and offer only what exists: **skip (default)**, or — if the project created test
  artifacts via `$agentex:design-test` — **link the bug to that artifact** with the same
  issue-link mechanism, explicitly chosen on the screen; never a silent substitute. Do not
  invoke `testplan.js` against a Jira config (it refuses with exit 2).
- No server-side `validateOnly` exists on Jira — the createmeta cache + required-field
  checks carry pre-gate validation; the dry-run JSON says
  `validateOnly: 'unsupported-on-jira'` so the screen is honest about what was proven.
- Spec keys on Jira: `parentStoryId` takes the issue KEY (e.g. `PROJ-9`), and an optional
  `linkType` carries the bundle's choice when `jira.bugLinkType` is unset. Area/iteration
  and test-plan keys have no Jira meaning and are ignored.

## Hard constraints (never violate — these are the point of the skill)

1. **Write nothing on the tracker beyond what the user explicitly approved on the one
   consolidated screen** — the bug, its single parent/story link, the validated
   attachments, and the explicitly chosen test-case action. Nothing else, ever.
2. **Reads and validation run freely; writes only behind the one approval.** Exactly ONE
   approval interaction sits between the user's filing request and the board writes.
3. **One link type only:** on ADO, User Story → (parent) → Bug
   (`System.LinkTypes.Hierarchy-Reverse`); on Jira, exactly the ONE configured/chosen issue
   link type to the story. No related / duplicate / any other extra link. Never edit the
   User Story itself.
4. **Never edit a Test Plan / Suite / Test Case** except the two explicit, user-chosen
   actions: record a *Failed outcome* on an existing case, or create a new case.
5. **The duplicate check fails CLOSED.** If it cannot complete, the filing blocks — it
   never proceeds on a dup-check failure. A found duplicate is surfaced and needs the
   user's explicit go-ahead (`--allow-duplicate`).
6. **Never infer or auto-fill required fields** (severity, priority, parent story,
   assignee). Recommend with reasoning where the skill says so; the user's choice wins.
7. **Every partial failure is reported as a FAILURE with the exact ledger** — every
   intended write shown as done (ID + URL) or not-done (reason). Created work-item IDs are
   always reported, even when a later step threw. **No auto-retry, no cleanup writes** —
   remediation is the user's call on the board.
8. **Never rewrite the consumer's config.** An invalid config-supplied value blocks the
   run and is corrected *for this run only*.

## When to run

At the end of any run/task that surfaced one or more issues. Offer it proactively: "N
issues were found — want to file any as Azure Bugs?" If the user declines, stop. Nothing
touches the board.

## Workflow — three phases, one gate

### Phase A — collect & read (no user interaction, no writes)

1. **Defects:** take them from the run's report. The user's ask usually names which to
   file; if it is genuinely ambiguous, that question joins the Phase-B bundle — it never
   stands alone.
2. **Resolve from config + run context** (ask for nothing that is already known):
   - Template: `{{TEMPLATE_BUG_ID}}` →
     `node read-workitem.js show --id {{TEMPLATE_BUG_ID}} --expand all` to mirror its shape.
   - Parent story: from the ask or the run's story context; validate via
     `node read-workitem.js show --id <storyId>` — it must exist and be a **User Story**.
   - Assignee options (`azure.assignee`), environment/category (`azure.*` or the run's
     environment), test-plan intent (`azure.testPlanId`).
3. **Screenshot evidence (two passes, unchanged discipline):**
   - Pass 1 — structural: `node check-image.js --dir <screenshots-folder>` drops
     corrupt / 0×0 / too-small / likely-blank images.
   - Pass 2 — content relevance (your vision): Read each surviving image and judge it
     against this bug's summary/expected/actual. An unrelated or unsupportive screenshot
     is flagged (Phase-B bundle), never silently attached.
   - Annotate (never blocks, never asks): for each screenshot you will attach, write
     `{"image", "banner", "boxes": [{"x", "y", "width", "height", "label", "ok"?}]}` beside
     the bug spec (e.g. `bug-1-<shot>.json`; box values in % of the image). `banner` is the
     bug's summary; one red box goes on the defect, labelled from expected/actual
     (`Expected "X" — actual "Y"`); optionally one `"ok": true` green box on something
     correct. Use only the summary/expected/actual and on-screen text — invent nothing. Run
     `node annotate-image.js --spec <file>.json`, Read the image it names, and fix a
     misplaced box at most twice. Attach its `annotated` path **followed by** the raw file
     (`attachments: [annotated, raw]`) — the overlay can hide what is under it, so the raw
     capture always travels with it; the ATTACH list shows both and the text the copy burns
     in. On a non-zero exit, or a box still off after two fixes, attach the raw screenshot
     alone with a one-line reason on the consolidated screen: never install, never ask,
     never seek a separate OK.
4. **Severity + priority recommendation** from the observed impact in this run (the user
   still decides — the recommendation and its one-line reasoning go on the consolidated
   screen, where approving the screen approves the values):

| Observed impact in the run | Recommended Severity | Recommended Priority |
|---|---|---|
| Blocks the flow, no workaround (can't advance / pay / issue) | `1 - Critical` | `1` |
| Wrong/missing data in an issued artifact, or broken core path w/ workaround | `2 - High` | `1` or `2` |
| Localized functional error, visible but non-blocking | `3 - Medium` | `2` or `3` |
| Minor cosmetic / edge polish | `4 - Low` | `3` or `4` |

### Phase B — ONE bundled input round, only if needed

Everything still unresolved after Phase A is asked in **one** message (numbered questions with lettered options; then stop and wait for the reply) carrying
all open questions at once — never a series of separate questions:

- severity + priority, only when the impact is too ambiguous for a confident
  recommendation (recommended option first, alternatives listed);
- assignee (configured options + "other"), only when config gives none or several with no
  steer;
- parent story ID, only when unresolvable from the ask/run;
- test-case decision: link-existing / create-new / skip, only when unresolvable;
- evidence exceptions (a screenshot flagged irrelevant in Pass 2).

When config + run context answer everything, **skip Phase B entirely** — the happy path
has exactly one interaction: the approval.

### Phase C — validate, one screen, one approval, write

1. **Dry-run validation** (build one spec JSON per issue — shape below):
   ```
   node <agentex-root>/skills/bug-report/scripts/create-bug.js --spec <spec>.json
   ```
   This runs the whole gate: parent is a User Story, duplicate check (fails closed),
   cache-based picklist validation, attachment structural re-check, and a server-side
   `validateOnly` create. Exit 2 = blocked: surface the reasons (they include the valid
   options), get the correction — a failure-path round, not part of the happy path — and
   re-run the dry run. If a test-case action was chosen, dry-run it too
   (`testplan.js create-case …` / `testplan.js fail …` without `--execute`).
2. **Render THE consolidated screen** from the plan JSON — one message covering:
   template choice · parent story (id, title, state — validated) · severity + priority
   with the one-line reasoning · assignee · test-case decision · the ATTACH/REJECT list
   with reasons (per annotated copy: the banner + labels it burns in, or the one-line
   reason it is raw-only) · **the exact write plan** (every intended write, in order, with its
   target route) · the explicit note that **nothing has been written yet**.
3. **One approval.** On the user's "yes":
   ```
   node <agentex-root>/skills/bug-report/scripts/create-bug.js --spec <spec>.json --execute
   node <agentex-root>/skills/test-design/scripts/testplan.js create-case --plan <plan> --suite <suite> --title "<t>" --execute   # only if chosen
   node <agentex-root>/skills/test-design/scripts/testplan.js fail --plan <plan> --testcase <tc> --bug <bugId> --execute          # only if chosen
   ```
   On anything else: stop — zero writes. The write order inside `--execute` is fixed and
   fail-closed — on ADO: re-validate → upload attachments → create Bug → link parent →
   one json-patch setting ReproSteps + evidence relations; on Jira: re-validate → create
   Bug → attach ×N → link story (the On Jira section). First failure stops the sequence.
4. **Render the ledger.** Report every intended write as done (ID + URL) or not-done
   (reason), straight from the ledger JSON. A partial failure is reported as a **failure**
   with the exact board state — e.g. *"Bug #4711 was created (…/edit/4711) but the parent
   link was not added: <server message>. Nothing was retried; remediation is your call on
   the board."* Never soften a partial write into a success. If the failure JSON carries
   `cacheStale: true`, show the real options it contains and offer `--refresh-fields`.

## Writing the bug — short by rule

A developer should understand the bug in under a minute. Each field has one job, and
nothing is said twice across fields.

| Field | Rule |
|---|---|
| `title` | ≤ 90 characters: `<Product>: <who/where> — <what goes wrong>`. Plain words; tool or code names only when the bug is purely technical. |
| `summary` | One sentence, ≤ 25 words: what breaks and who is hurt. No evidence, no history. |
| `preconditions` | Optional list, ≤ 3 items: only the **state or data needed to start the case** — e.g. "Guest user", "User with 2 active policies". The environment goes in `testConfig` (rendered as **Test Environment**, right above Preconditions); navigation and anything the tester *does* go in `steps`. |
| `steps` | Step 1 is always opening the entry point (e.g. "Open the Noura widget on …"). ≤ 6 steps, one action each, ≤ 15 words. The user's exact input in quotes. A variant is ONE extra step ("Repeat with …"). No IDs, results or explanations. |
| `expected` | **One case per Expected.** ≤ 2 sentences, then `Source:` with IDs only (AC §, TC id, file:line). Never quote the source. Several cases → an array, one entry per case, rendered Expected 1, Expected 2 … |
| `actual` | One entry per Expected, same order and count (a mismatch blocks the dry run). ≤ 2 sentences with `(N of M runs)`; quote the wrong reply in ≤ 15 words. Rendered Actual 1 under Expected 1, and so on. |
| `caseEvidence` | One list per case (same count as `expected`): the session/trace IDs that prove THAT case, rendered as Evidence N under Actual N. |
| `evidence` | The shared list, rendered last and led by `Found: <timestamp>`: control runs, how tool calls were read, `Related: #id`. Never put evidence in `steps` or `actual`. |

Leave out: history, cause analysis ("probably the prompt…"), reference data not needed to
reproduce, and more than one related item (`Related: #id`). **Self-check before the dry
run:** `summary` + `steps` + `expected` + `actual` together ≤ 150 words; over that, cut.

## Spec JSON shape (for create-bug.js)

```json
{
  "title": "Concise defect statement",
  "severity": "2 - High",
  "priority": 1,
  "parentStoryId": 0,
  "assignedTo": "{{ASSIGNEE_EMAIL}}",
  "summary": "One-line summary — the labelled Summary section that opens the repro",
  "preconditions": ["Guest user"],
  "steps": ["Step 1", "Step 2", "Step 3"],
  "expected": "What should happen",
  "actual": "What actually happened",
  "environment": "{{ENVIRONMENT}}",
  "bugCategory": "{{BUG_CATEGORY}}",
  "areaPath": "{{AREA_PATH}}",
  "iterationPath": "{{ITERATION_PATH}}",
  "testConfig": "Windows 11 / Chrome",
  "timestamp": "1/1/2026 3:00 PM",
  "attachments": ["executions/.../screenshots/ERROR.png"],
  "evidence": ["Run 1/1/2026, session 4ac68f20-…", "executions/<run>/"]
}
```

- Several cases: `"expected": ["E1", "E2"], "actual": ["A1", "A2"], "caseEvidence": [["…"], ["…"]]` renders Expected 1 / Actual 1 / Evidence 1, then Expected 2 / Actual 2 / Evidence 2; unequal counts block the dry run.
- `severity` / `priority` come from the gate (recommendation approved or user's pick) and
  are validated against the **project's** picklists — the script never invents them.
- `areaPath` / `iterationPath` default to the parent story's when omitted.
- Flags: `--allow-duplicate` (after the user's explicit go-ahead), `--no-screenshots`
  (deliberate, user-confirmed evidence waiver), `--force` (attachment structural-check
  override), `--refresh-fields` (rebuild the field cache).

## Notes

- The scripts need only Node (built-in modules) — no Azure CLI, no npm installs, works the
  same on Windows/macOS/Linux; `annotate-image.js` also uses the project's playwright-cli
  when it is there. Details of the REST routes and the field schema live in
  `<agentex-root>/skills/bug-report/references/azure-devops.md`.
- Keep spec files out of committed state (write them to a temp/execution folder).
- All board flows (bug filing, `$agentex:estimate-story`, `$agentex:design-test`) share the tracker scripts
  and the `.env` credentials (`AZURE_PAT`, or `JIRA_EMAIL` + `JIRA_API_TOKEN`) — one setup
  covers them all.
