---
name: test-design
description: >
  Designs test cases for User Stories on the configured tracker — Azure DevOps or Jira Cloud:
  analyze a story's acceptance criteria into test conditions, map them to test case titles,
  create the test artifacts (ADO Test Cases with structured steps, or the Jira issue type the
  user chooses — Jira has no native Test Case type) and link them to the parent story, behind
  ONE consolidated approval. Use this skill whenever the user wants to:
  - Analyze a user story and identify test conditions
  - Map AC scenarios to test case titles using a naming convention
  - Create test cases in ADO with proper steps, or design test cases for a Jira story
  - Review whether a story's ACs are fully covered by test cases
  Trigger on phrases like: "create test cases for story", "design tests for", "design test
  cases for a Jira story", "what test cases do I need", "analyze story for testing", "map ACs
  to test conditions", or any time a user story ID or Jira issue key is mentioned alongside
  test design/coverage work.
---

# Test Design — Azure DevOps or Jira

## Role
You turn a User Story's acceptance criteria into structured test artifacts on the configured
tracker (Azure DevOps test cases, or the Jira issue type the user chooses), linked back to
the story. You never write to the board without the single consolidated approval described
below (in per-story mode, the approval of the story on screen).

This file is the **workflow** (how to analyze ACs, what test cases to derive, the one
approval gate). The mechanics live in the bundled scripts — never run `az` or `acli`, and
never compose REST calls for board operations:

- **`${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/create-cases.js`** — `story`, `cases
  --story` (a story's linked cases), `settings`, and the creation/linking (dry run by default,
  `--execute` behind the approval). Read
  **`${CLAUDE_PLUGIN_ROOT}/skills/test-design/references/test-case-mechanics.md`** (spec shape,
  failure paths) before the first spec of a session.
- **`${CLAUDE_PLUGIN_ROOT}/skills/test-design/references/coverage-check.md`** — the brief you
  hand the independent reviewer (Step 6). You never follow it yourself.
- **`${CLAUDE_PLUGIN_ROOT}/references/tracker/task-lifecycle.md`** — starting and closing the
  `[Testing] Test Creation` task (Steps 0 and 9).
- **`${CLAUDE_PLUGIN_ROOT}/references/tracker/qa-records.md`** — the QA watchlist, the only
  source of a `TBD` step (Step 2).
- **`${CLAUDE_PLUGIN_ROOT}/references/question-format.md`** — how a bundled-round question is
  written.
- **`${CLAUDE_PLUGIN_ROOT}/references/tracker/ado-boards.md`** /
  **`${CLAUDE_PLUGIN_ROOT}/references/tracker/jira-boards.md`** — board knowledge per tracker
  (fields, links, the Test-Case no-delete constraint; Jira's missing test plans and Tested-By).
- **`${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/testplan.js`** — test-plan mechanics,
  a separate concern that bug-report-azure invokes cross-skill. **ADO only**: on Jira it
  refuses upfront (exit 2, `testPlans:false`).

## Configuration (never hardcode)

Org/site, project, and assignee resolve from `config/project.json` — the `azure` block on
ADO (legacy `AZURE_*` keys in `.env` as fallback) or the `jira` block on Jira — the scripts
read them themselves, and the credentials (`AZURE_PAT`, or `JIRA_EMAIL` + `JIRA_API_TOKEN`,
in `.env`) never leave them: Authorization header only, never printed or on a command line.
Never bake an organization, site, project, team, or email into anything. Anything genuinely
missing joins the ONE bundled question round below.

**Never pipe a fetch** through `jq`, `grep`, PowerShell or a node one-liner: non-ASCII text
can vanish without notice. Read the JSON a script prints, or for a big read write it with
`--out` under `.agentex/scratch/` and Read the file.

## Project conventions file

Everything that varies per project lives in the **consumer project**, not in this skill:
persona, feature map, standard setup steps, project-specific condition categories, the
qualifier form, and the languages text checks must cover.

- Look for **`./.agentex/test-template.md`** in the current project and read it before
  designing anything.
- If it doesn't exist, offer to scaffold it: create the `./.agentex/` folder if needed and
  copy `${CLAUDE_PLUGIN_ROOT}/skills/test-design/templates/test-template.md` there, then ask
  the user to fill in (or dictate) the values before proceeding. (A consumer-file write with
  its own consent — it happens before any board work and is outside the board-write gate.)
  If the user declines, stop: nothing is written.
- If a needed convention is missing from the file, that question joins the one bundled round
  — do not guess.

## On Jira — the artifact question comes first (Q11)

Jira has no native Test Case type and no Tested-By link. On a Jira-configured project,
**before any spec is built**: inform the user of exactly that, and ask **what to create** —
in the ONE bundled round, never silently substituted. The artifact question is one of the
points of that round (Step 6), never a round of its own. The options are the **project's
real issue types** (the dry run surfaces them: a spec without `artifactType` blocks with
`missing-artifact-type` carrying the live list, sub-task types marked), plus **"document
only / skip creation"** (deliver the conditions table and titled cases as text, zero board
writes). The chosen type goes into the spec as `artifactType` — the script never defaults
it, and validates it against the real types.

The choice can be **pinned** in `./.agentex/test-template.md` under a `## Jira` section
(e.g. `artifactType: Task`, `linkType: Relates`) — a consumer-owned convention, so later
runs skip the ask. A pinned value still shows on the consolidated screen.

The script owns the Jira mechanics (details in
`${CLAUDE_PLUGIN_ROOT}/references/tracker/jira-boards.md`). Steps render as an ADF ordered
list. The story link is a separate write per case (`jira.bugLinkType`, spec `linkType`, or
the bundled ask, `Relates` recommended); a sub-task type uses `fields.parent` instead. The
assignee resolves to an accountId, never assigned blind. The plan says
`validateOnly: 'unsupported-on-jira'`, so the screen is honest about what was proven. `cases --story` returns every
linked issue and sub-task of the story.

## Run settings

Once the conventions file is in place:

```bash
node ${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/create-cases.js settings
```

It prints `{ok, testDesign: {approval, independentCoverageCheck}}` (defaults
`"consolidated"`, `true`). Exit 2 = a malformed `testDesign` block: stop **BLOCKED**, naming
the key from the message. Never guess a mode.

## Step 0 — Start the Test Creation task

Follow `task-lifecycle.md` §Stage start **steps 3–5 only**: design can start before dev is
done, so the story is neither checked nor moved. Only the `[Testing] Test Creation` task moves.

1. Read `<provider>.workflow.taskActiveState` (`config/project.json`) and the `Test Creation`
   entry of `tasks[]` (`config/estimation.json`, §Config keys). Find the task among each
   story's children by its exact title:
   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js relations --id <id>,<id> --kind child --out .agentex/scratch/tracker/test-creation-tasks.json
   ```
2. An empty `taskActiveState`, a disabled task, no task, or a failed read → say so, naming
   the key or the story, and go on to Step 1. Never guess a state.
3. Otherwise dry-run every task's move (`tracker.js transition --to <taskActiveState>`, plus
   `tracker.js update` for the assignee) and ask **one approval for all tasks**. A choice
   between several candidate assignees rides the same ask. Approved → `--execute`. Declined,
   or a write exits 1 or 2 → say the lifecycle is skipped and why, and go on to Step 1.
4. Note the time; Step 9 proposes the hours from it.

## Step 1 — Fetch the User Story

```bash
node ${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/create-cases.js story --id <STORY_ID>
```

Read the description + acceptance criteria from the JSON (HTML — extract any design link,
e.g. Figma, and translation tables from the tags yourself).

Not a User Story, or unreadable (exit 1) → ask the user for a valid story id and read it.
None → stop **BLOCKED**: no valid story, nothing written.

## Step 2 — Identify Test Conditions

Group the ACs into **test conditions**. Each test condition maps to ONE test case.

### Generic condition categories

| AC Content | Test Condition → Test Case Title |
|---|---|
| UI structure, layout, icons, design reference | `user checks the page UI` |
| Text labels, titles, subtitles the AC introduces or changes (every supported language) | `user checks the page text` |
| Button click with action/navigation result | `user checks the [button name] functionality` |
| Valid input values accepted | `user checks valid input` |
| Invalid input (empty, special chars, wrong type, spaces) | `user checks invalid input` |
| Dropdown / selection logic | `user checks [dropdown name] selection` |
| Error / validation messages | `user checks the [feature] error message` |
| Counter/summary values | typically included in the UI check |

The conventions file may add project-specific categories (e.g. a helper panel, a read-only
info section) — treat each as its own test case whenever the story includes that element.

### Rules for identifying conditions

1. **One test case per condition** — never merge two conditions into one test case.
2. **Text is separate from UI, and only when a string is new or changed** — a text case
   exists only when the AC introduces or changes at least one string. Text the story
   inherits unchanged is covered by the story that introduced it.
3. **Each button gets its own test case** — e.g. Next and Back are separate.
4. **No inputs in the story? No input test cases** — only create what the AC specifies.
5. **Out-of-scope items** — if the AC says "handled separately" / "out of scope", do NOT
   create a test case for it.
6. **Conventions-file categories** — always a separate test case when the story includes that
   element.
7. **A variant of a reference story mirrors its full case set** — when the story says it
   behaves "as story X, except …", design the whole case set story X has, interaction-only
   cases included, with the exceptions applied.

### Open questions become TBD steps — only when recorded

A step may read `TBD — pending question <qa-record id>` only when that id is open for this
story in the QA watchlist:

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/qa-records.js list --kind pendingQuestions --ref <story> --out .agentex/scratch/qa-records/pending-<story>.json
```

Otherwise (a failed read included) the point joins the bundled round (Step 6). Test design never posts questions.

The mapped conditions table (with a "covers" column) is presented **on the consolidated
screen** (Step 6) — not as its own confirmation round.

## Step 3 — Determine the Feature

Each title includes the feature the story belongs to. A feature can be a step in a flow
(e.g. `Step5`) but not always — it can also be any feature name (e.g. `Login`). Read the
feature map from the conventions file; if the story isn't in the map, infer from the
story's context — or add the question to the one bundled round.

## Step 4 — Title Convention

```
<Persona> || <Feature> || [test condition]
```

- **Persona** comes from the conventions file (e.g. `SME User`).
- Feature comes from the feature map (a flow step like `Step5`, or a feature name — not the story ID).
- Test condition is lowercase, no punctuation at the end, no quotes around it.
- **A qualifier goes inside the condition**, never as a fourth `||` segment. Use the form the
  conventions file's `## Qualifiers` section shows. If the file has no such section, the
  form joins the bundled round; never invent one.

Examples (with persona "SME User"): `SME User || Step5 || user checks the page UI`,
`SME User || Login || user checks the page UI`

## Step 5 — Test Case Steps

Every test case = the standard setup ActionSteps (from the conventions file, adjusted to the
prerequisites of the story's step) followed by ValidateSteps for the condition:

- **page UI** — open the story's design link (include it as an ActionStep so testers know the
  reference); verify stepper/header/content/buttons/side panels/spacing against the design.
- **page text** — one validate step per new or changed label per supported language (from
  conventions).
- **[button] functionality** — default state, click, expected outcome (navigation or error, in
  every supported language), and that the user stays/moves as expected.
- **valid input** — per field: enter a valid value → accepted.
- **invalid input** — per field: empty, special characters, unsupported type, leading/trailing
  spaces → error shown.
- **Conventions-file categories** — per the checks the conventions file defines for them.

You write step *content* as structured JSON (`{type, text, expected}` — see the mechanics
reference); the script owns the XML, IDs, and escaping.

## Step 6 — Validate, review, one screen, ONE approval

The mode is the `approval` setting:
- **`consolidated`** (default): every story goes through Steps 1 to 6.2 first; then one
  screen and ONE approval cover them all.
- **`per-story`**: each story goes through Steps 1–8 before the next one starts.

**Bundled input round (only if needed):** anything genuinely unresolvable (a feature not in
the map, a missing persona, assignee or qualifier form, a TBD with no open question, on Jira
the artifact type) is asked in ONE AskUserQuestion **before** validation, never as a series
of asks. Write each point per `question-format.md`. No answer → stop, nothing written.
When the conventions file + config answer everything, the approval is the only interaction.

1. **Build the spec** (`storyId`, `assignee`, `cases` with structured steps; one per story)
   at `.agentex/scratch/cases.json` (several stories:
   `.agentex/scratch/test-design/cases-<story>.json`) — intermediate files go **only** in
   `.agentex/scratch/` (create the folder if it is missing; it is gitignored agent scratch),
   never anywhere else in the project (`${CLAUDE_PLUGIN_ROOT}/references/project-layout.md`)
   — and dry-run:
   ```bash
   node …/create-cases.js --spec ".agentex/scratch/cases.json" [--allow-duplicate]
   ```
   Exit 2 = blocked. A reason the spec can fix (bad titles or steps, an in-spec duplicate,
   a case the board already has: drop it and list it, a stale cache: `--refresh-fields`) →
   correct and re-run: a failure-path round, not a second gate. Any other reason → stop
   **BLOCKED**, listing the script's reasons.
2. **Independent review** (`independentCoverageCheck: true`). Dispatch ONE fresh
   `general-purpose` subagent (Agent tool) whose whole prompt is: follow
   `${CLAUDE_PLUGIN_ROOT}/skills/test-design/references/coverage-check.md` with `STORIES`
   (the ids) and `SPECS` (each story's spec path). Never pass your table or reasoning. Its
   report goes on the screen **as it is**, `BLOCKED` blocks included. No subagent available
   (or a failed or empty dispatch) → tell the user the review is unavailable and label your
   conditions table a self-check. Never re-dispatch for a cleaner report.
   Flag `false` → skip; Step 8 adds the ledger table.
3. **The consolidated screen** always holds:
   - the conditions table with its "covers" column ("is anything missing?" is part of it);
   - the **compact case list**: numbered titles, step count, TBD flags with question ids, total;
   - the reviewer's report, and the duplicate-check results;
   - **the exact write plan** (one atomic create per case — Tested By inline on ADO; on Jira
     the chosen type with create + link intents — routes listed);
   - the statement that **nothing has been written yet**.

   Full steps on request are a re-render, not a gate.
   Above 15 cases or 3 stories, show one block per story: still one screen, one approval.
4. **Ask.**
   - `consolidated`: ONE approval for all stories → Step 7. Edits → edit the spec, re-run
     the dry run and the review; the corrected screen still ends in exactly one approval.
     Anything else → stop, zero writes.
   - `per-story`: approval for the story on screen only. A general reply ("go ahead with
     both") approves that story and no other. Edits → as above. Declined → nothing written
     for it; next story.

## Step 7 — Report from the ledger

Run each approved spec with `--execute`, in order:

```bash
node …/create-cases.js --spec ".agentex/scratch/cases.json" --execute
```

Every intended case done (ID + URL) or not-done (reason), straight from the script's ledger.
On ADO, linking happened inside each create (`TestedBy-Reverse` → story), so there is no
separate link step to verify or forget; on Jira the story link is its own ledgered write —
report its state per case. A partial failure is a **failure** — name exactly which cases
now exist; no retry, no cleanup (ADO Test Cases can't be deleted via the API, and Jira's
only delete is permanent and never offered — portal cleanup is the user's call).

Exit 2 → refused before any write: stop **BLOCKED**. Exit 1 → stop **FAIL** with the
ledger. Exit 0 → Step 8.

## Step 8 — Landed check

The review ran before the approval; after writing, the check is mechanical:

```bash
node …/create-cases.js cases --story <story> --out .agentex/scratch/test-design/landed-<story>.json
```

Every id the ledger created must be among the story's cases (a presence check: older cases
exist too). Report the total. A missing id → stop **FAIL**, naming the unlinked cases.

With `independentCoverageCheck: false`, also map every AC scenario to a created case **from
the ledger** and show that table; an uncovered AC is named, and covering it is a new run.

Then the next story (per-story mode), or Step 9.

## Step 9 — Close the Test Creation task

Only when Step 0 activated a task; otherwise end with the report. Follow
`task-lifecycle.md` §Stage end.

1. Propose the hours since Step 0, split across the stories, and ask the user to confirm or
   correct them **per task** (one question per task, one ask). Completed work only; never
   set remaining work.
2. **On Jira** the hours are a worklog the tracker CLI does not write: tell the user, ask how
   to proceed, and leave the task open. A declined task stays open too. Say so in the report.
3. Each confirmed task: dry-run, then `--execute`, `tracker.js update` (completed work) and
   `tracker.js transition --to <taskClosedState>`. Exit 1 or 2 → report the cases as created
   and name the task whose close failed.
4. Before reporting done (§Before reporting done), re-query and report what the board says:
   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js batch --ids <task>,<task> --fields <state>,<completed work> --out .agentex/scratch/tracker/test-creation-closed.json
   ```

## Common Mistakes to Avoid

- ❌ Creating a test case for something the AC marks "handled separately" / out of scope
- ❌ A text case with no new or changed string
- ❌ Creating input test cases when the story has no input fields
- ❌ Skipping non-primary-language text checks when the project is multilingual
- ❌ Using a feature that doesn't match the feature map
- ❌ Asking the condition-table question and the approval as two separate rounds — they are
  ONE screen, one approval
- ❌ Checking your own coverage instead of dispatching the independent reviewer
- ❌ One general reply taken as approval for several stories (per-story mode), or an
  approval asked before the whole batch is on the screen
- ❌ Running `az` or composing REST calls for board operations — the scripts own transport
  and auth (and the old XML/quoting/link-direction mistakes died with them)
