# Jira QA

If your team tracks work in Jira Cloud, AgenTeX runs the same QA flows it runs on Azure
DevOps — estimate QA effort, design test artifacts from a story's acceptance criteria, and
file bugs found during a run — always with **one consolidated approval** before anything is
written. Every Jira flow talks to the Jira Cloud REST API (v3) directly through bundled
scripts over Node's built-in fetch; no Atlassian CLI (`acli`) and no npm installs are
needed. A project uses **one** tracker: the setup wizard asks which (Azure DevOps, Jira, or
none) once, and only that provider's block is written — never a silent default. Using Azure
DevOps instead? See [azure-devops.md](./azure-devops.md).

## One-time setup

The `/init-test` wizard is the easy path — pick **Jira Cloud** at the tracker question and
fill the fields; it writes the `jira` block and routes the credentials to `.env`. Manually,
the same shape is:

1. Fill the `jira` block in `config/project.json`:

   ```json
   {
     "jira": {
       "site": "yourteam",
       "project": "PROJ"
     }
   }
   ```

   - `site` — your Jira Cloud site: a bare name becomes `https://<name>.atlassian.net`, a
     full URL is used as-is. `project` — the project **key** (e.g. `PROJ`).
   - Optional: `board` (steers sprint discovery when more than one sprint is open),
     `assignee` (default assignee email(s), comma-separated), and the documented overrides
     `storyType` (default `Story`), `subtaskType`, `bugLinkType`, `storyPointsField`,
     `acceptanceCriteriaField`.
   - There is **no `.env` fallback for these non-secrets** — they live in the config block
     only.

2. Put your credentials in `.env`:

   ```
   JIRA_EMAIL=you@example.com
   JIRA_API_TOKEN=
   ```

   The token is an **Atlassian API token**: create one at
   **id.atlassian.com → Security → API tokens** ("Create API token"). The bundled scripts
   read both values from `.env` themselves and send them only in the Authorization header
   (`Basic base64(email:token)`); neither is ever printed, logged, or placed on a command
   line — the email is treated as credential material too.

That's the whole setup — the same permission rule (`Bash(node:*)`) that covers the ADO
flows covers every Jira flow; nothing new to allow.

## What your Jira project needs

A brand-new Jira project usually misses one of these. You don't have to check up front:
each flow detects a missing piece at run time, before writing anything, and tells you
the fix.

- **Sprints** (for `/estimate-sprint`, or `/estimate-story` without keys): a Kanban board has no
  sprints. In a team-managed project turn on **Project settings → Features → Sprints**;
  in a company-managed project use a **Scrum** board. Then **start** a sprint that holds
  the stories. You can also skip sprints and estimate specific stories by key.
- **Time tracking** (estimated hours on the `[Testing]` sub-tasks): Jira lets an app
  write hours only when the **Time tracking** field is on the sub-task's screen. AgenTeX
  checks this on every run. If the field is on the create screen, the hours go in with
  the create; if only on the edit screen, each sub-task is created and then updated with
  its hours. If it is on neither, the sub-tasks are created **without hours**, each
  description says `Estimate: <n>h`, and the approval screen tells you so before
  anything is written. Writing real hours on such a project is **not supported**: a Jira
  admin has to add the field (site: **Settings → Work items → Time tracking**;
  team-managed: **Project settings → Work types → Subtask**; company-managed: the
  sub-task's screens). Hours you see in the Jira UI may have been set by Automation for
  Jira, which isn't limited by screens. Without time tracking, the first-run proposal of
  `config/estimation.json` can't read past estimates either: it falls back to labelled
  starter defaults and says why (descriptions are never read as estimates).
- **A Bug type** (bug filing): add **Bug** to the project's work types if it isn't there.

Menu names differ slightly between Jira versions ("Issues" vs "Work items").

## What each flow does on Jira

### `/estimate-story` and `/estimate-sprint` — QA effort as sub-tasks

`/estimate-sprint` estimates every story in the open sprint; `/estimate-story <keys>` the
stories you name (no keys → the open sprint too). Both use the same flow and the same file
as on Azure DevOps ([azure-devops.md](./azure-devops.md#walkthrough-estimating-a-sprint)):
the `[Testing]` tasks, their hour ranges and the rating factors come from your project's
`config/estimation.json`, and Claude only rates each story's factors 0–4 — a script turns the
ratings into hours inside each task's range. The tasks are created as **sub-tasks** of each
story, with the hours mapped to Jira **time tracking** (`originalEstimate`/`remainingEstimate`)
and the label `testing`.

**First run (no file yet).** The run reads the time-tracking **Original Estimates** of the
`[Testing]` sub-tasks in your board's last **two closed sprints** and proposes the file from
them — min/max per task name, with abnormal values asked about on the same approval screen
(count it · use the suggested value · type a number). The board is `jira.board` (or
`--board`); without one, the project's one non-Kanban board is used, and when there are
several you're asked which board's sprints to read in the single question round. If past
sub-tasks carry no Original Estimate — typically because time tracking is not on the
sub-task screen, so earlier runs put `Estimate: <n>h` in each description (hours mode
`none`) — the proposal is the labelled **starter defaults**, with that cause named;
descriptions are never read as estimates. One approval writes the file and creates the
sub-tasks.

The current sprint resolves via JQL (`sprint in openSprints()`); when several sprints are
open, the run blocks with the real sprint names and asks which one (set `jira.board` to steer
it permanently). The project's sub-task type is discovered from create metadata — exactly one
→ used; several → asked once and pinned via `jira.subtaskType`. Assignee emails resolve to
Jira accountIds at validation time, shown on the consolidated screen. Sub-tasks ride their
parent story's sprint — there is no iteration/area to set. To rebuild the file from history
later, delete or move `config/estimation.json`.

### `/design-test` — test artifacts, your choice of type

Jira has **no native Test Case work-item type**. Before building anything, AgenTeX tells
you exactly that and asks **what to create** — the options are your project's real issue
types (sub-task types marked), plus "document only / skip creation". Steps render as an
ordered action → expected list in the artifact's description (Atlassian Document Format,
composed by the scripts). Non-sub-task artifacts link back to the story via an issue link
type you choose (`Relates` recommended, pinned via `jira.bugLinkType`); a sub-task artifact
is parented directly. The choice can be pinned in your project's
`.agentex/test-template.md` under a `## Jira` section so later runs skip the ask.

The rest of the flow matches Azure DevOps: a fresh subagent reviews the spec against the
story before the one approval screen (compact case list, the review as it came back, the
write plan), and after writing, `cases --story` confirms each artifact is linked to the
story. If `jira.workflow.taskActiveState` is set, the story's `[Testing] Test Creation`
sub-task is started first. At the end, the hours are a Jira worklog, which AgenTeX does not
write: Claude tells you so, asks how you want to proceed, and leaves the sub-task open.

### Bug filing after a run

The same flow an Azure DevOps project gets: `bug-report.js` **context → prepare → execute**,
one consolidated approval, one exact ledger.

- **Ranked duplicate review.** Candidates are every Bug linked to the story (any link type,
  either direction) plus the story's Bug sub-tasks, and — through the project-wide mirror —
  Bugs filed under other stories. The mirror is
  `.agentex/cache/bugs/tracker-bugs-jira.json` (gitignored), kept current by one JQL delta
  per filing and scoped by `jira.bugCacheDays` (default 365; `0` turns it off). A first
  sync of a very large project can block with "lower `jira.bugCacheDays`". The agent
  ranks them, you judge the shortlist; `--refresh-bugs` rebuilds the mirror. Before any
  search the adapter asks Jira who the credentials act as: Jira answers a wrong token
  anonymously with an empty result, which would read as "no duplicates", so a rejected
  or anonymous identity blocks the filing instead.
- **The plan.** Write order is inverted around attachments, because Jira attaches files to
  an existing issue: **create Bug → attach screenshots → link story**, all shown in the plan
  you approve. The bug's repro (summary, steps, expected/actual, environment) is composed
  as rich ADF; `priority` is validated against your project's real priority **names**; a
  severity-like **custom** field is used only when your Bug screen has one — otherwise
  severity is omitted and the approval says so. The bug links to its story via the
  configured/chosen issue link type (`jira.bugLinkType`, or asked once with the live link
  types as options). The approval also states `validateOnly: unsupported-on-jira`.
- **No test-case action.** Jira has no test plans or runs, so the Bug is filed without one;
  you are told once, and `fail-existing` / `create-new` are refused before any request.
- **The ledger.** A partial failure names the created key, which attachments landed, and the
  link state — nothing is retried or cleaned up silently.

When the project has playwright-cli, each screenshot is attached with an annotated copy
ahead of it (red box and label on the defect, a one-line summary banner), exactly as on
Azure DevOps.

### `/analyze-story` — requirement gaps as questions

The same flow as on Azure DevOps: one screen, then **one** approval posts the comment with a
real Jira mention of the story's creator (`jira.analysis.mention`), records each question on
the QA watchlist and handles the `[Testing] Requirement Review` sub-task. Jira time is a
worklog the tracker CLI does not write, so the screen asks whether to close the sub-task
without hours or leave it open.

### Board scan and reconciliation

"Scan the board" and "what's really left in testing" work as on Azure DevOps, from your
`jira.workflow` states. Two Jira differences: the board scan cannot count test cases (see
the limitations below), and closing a `[Testing]` sub-task asks the same hours question as
above.

### Field validation & the cache

Field metadata comes from Jira's per-issue-type create metadata and is cached per project
in `.agentex/cache/tracker-fields-jira.json` (gitignored, like the ADO cache). Every
supplied value is validated against your project's **real** allowed values before the
approval screen; a stale cache surfaces the real current options and offers
`--refresh-fields` — never a silent substitution. Site-specific custom fields (Story
Points, severity) are discovered by display name and confirmed once per project
(`jira.storyPointsField` pins the choice) — never guessed.

## Known limitations on Jira

Honest capability gaps, declared by the adapter's capability flags — each one is
**informed and asked (never silently substituted)**:

| Capability flag | Jira | What AgenTeX does about it |
|---|---|---|
| `testPlans` / `testRuns` = `false` | Jira Cloud has no test-plan/suite/run APIs | Test-plan operations refuse upfront with a one-line "not supported on this tracker" answer. During bug filing you are told about the gap once and the Bug is filed without a test-case action. |
| `relations.testedBy` = `false` | No Tested-By link type exists | Test artifacts link back to their story via an issue link type you choose (`Relates` recommended) — shown on the screen, never a silent substitute. |
| `validateOnly` = `false` | No server-side create dry-run | The create-metadata cache + required-field checks carry pre-gate validation; the plan states `validateOnly: 'unsupported-on-jira'` so the approval screen is honest about what was proven. |
| `deleteWorkItem` = `false` | Jira Cloud's only issue delete is **permanent** (no Recycle Bin) | Never offered — a delete ask gets an upfront "not supported on this tracker" answer; cleanup in the portal is your call. |
| No native Test Case type | — | `/design-test` informs you and asks what to create before writing anything (see above). |
| `relations.testedBy` = `false` (board scan) | Test cases can't be counted per story | The board scan uses the `[Testing] Test Creation` sub-task state instead (finished = test cases exist), marks those rows as a stand-in, and says so at the top of the report. |

Everything else — one consolidated approval per write batch, fail-closed validation, exact
per-write ledgers, secrets never printed — is identical to the ADO flows.

Two gaps that are not capability flags, known as of 0.23.0:

- **The write path has not run against a live Jira site yet.** Every Jira flow is covered
  by offline tests, and the reads were checked live, but creating sub-tasks, test artifacts,
  and bugs on a real site has not. Read the approval screen with that in mind, and check
  the first run's ledger on the board.
- **A rejected token can look like an empty project.** Jira answers a wrong email/token pair
  as an anonymous user. A missing issue now reports the credentials (see
  [Troubleshooting](#troubleshooting)), but a search can still come back empty instead of
  failing. So "no story in an open sprint" or "no duplicates found" can mean your
  credentials were rejected. If you see one you don't expect, check `JIRA_EMAIL` and
  `JIRA_API_TOKEN` first.

## Troubleshooting

- **"Jira is not fully configured — missing: jira.site / jira.project"** — fill the `jira`
  block in `config/project.json` (or re-run the `/init-test` wizard).
- **"Jira credentials are incomplete"** — add `JIRA_EMAIL` and `JIRA_API_TOKEN` to `.env`
  (both are required; the token comes from id.atlassian.com API tokens).
- **401/403 with a credential hint** — the hint names the env vars only (never values):
  regenerate the token, check the email matches the token's account.
- **"Jira rejected the credentials (GET /myself → 401), so it answered anonymously with a
  404"** — Jira doesn't refuse a wrong email/token pair on most routes; it answers as an
  anonymous user, which can't see any issue. Put the email of the account that created
  the token in `JIRA_EMAIL`.
- **`no "Story" sits in an open sprint`** — the board is Kanban, or no sprint is started,
  or the sprint is empty. See [What your Jira project needs](#what-your-jira-project-needs),
  or estimate specific stories by key instead.
- **"hours will NOT be written"** on the estimation approval screen — the Time tracking
  field isn't on the sub-task's screens. Approve to create the sub-tasks without hours, or
  ask a Jira admin to add the field (same section).
- **"More than one tracker provider is configured"** — a config carrying both an `azure`
  and a `jira` block fails closed; keep exactly one provider block (the wizard enforces
  this on save).
