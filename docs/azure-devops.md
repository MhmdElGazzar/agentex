# Azure DevOps QA

If your team tracks work in Azure DevOps, AgenTeX can estimate QA effort, generate test cases
from a story's acceptance criteria, file bugs it finds during a run, and reach Azure resources
mid-test — always with your confirmation before anything is written. Every ADO flow — bug
filing, estimation, test design, test-plan updates — talks to the ADO REST API directly
through bundled scripts; no Azure CLI is needed for any of them. (`az` remains only for
reaching Azure *resources* mid-run, below.) Using **Jira** instead? The same flows run on
Jira Cloud — see [jira.md](./jira.md).

## One-time setup

1. Fill the `azure` block in `config/project.json` — `org`, `project`, `team`, `assignee`
   (legacy `AZURE_*` keys in `.env` still work). `org` accepts a full URL or a bare org name;
   a URL carrying credentials, a query string or a fragment is refused.
2. Put your PAT in `.env` as `AZURE_PAT=`. **That's the whole setup** — the bundled tracker
   scripts read it from `.env` themselves and send it only in the Authorization header; it
   is never printed, logged, or placed on a command line.

## Walkthrough: estimating a sprint

```
/estimate-sprint                  # every User Story in the current sprint
/estimate-story 12345 12346       # named stories (no IDs → the current sprint too)
```

Both commands run the same flow, read the same file, and end at the same single approval.

**Your estimation file.** `config/estimation.json` holds your team's method, and you can edit
it at any time (the next run uses the edit, no questions asked):

| Field | What it holds |
|---|---|
| `tasks[]` | The `[Testing]` tasks every story gets — `name`, `enabled`, `minHours`, `maxHours`. You control how many there are, their names, their order, and each one's range; disabled tasks are never created. |
| `factors` | What Claude rates each story on, with a weight per factor — add, remove, rename or re-weight freely. |
| `source` | Where the numbers came from (a record; editing it changes nothing). |

Commit it with your project. AgenTeX never edits, repairs or replaces it; an invalid file
stops the run with every problem named (see [configuration.md](./configuration.md)).

**The first run proposes it from your own history.** With no file yet, the run reads the
**Original Estimates** your team gave its `[Testing]` tasks in the team's last **two closed
iterations** (the `azure.team` setting, like the current sprint), groups them by task name,
and proposes one task per name with min = the lowest and max = the highest estimate. The
proposal sits on the same consolidated screen as the run's estimates: which sprints were
read, how many tasks were counted, and how many were skipped (no Original Estimate, or no
task name after the `[Testing]` marker).
Completed and remaining work are never read. Values far from the rest — by default more than
3× or under a third of a task's usual estimate (a tunable default, not a guarantee) — are
listed with the story and the usual range, each with three choices: **count it · use the
suggested value · type a number**. The suggested value is in use until you choose; any choice
re-renders the screen. With no usable history (no closed iteration, no `[Testing]` task, or
no Original Estimate on them), the proposal is a set of clearly labelled **starter
defaults** — five tasks, about 3 h per story at every min and 5 h at every max — with the
reason. One approval writes the file and creates the tasks; declining writes neither.

**How a story gets its hours.** Claude reads each story (scenarios, fields, validations,
integrations…) and rates every factor in the file from 0 (none) to 4 (the most your team
sees). A bundled script turns the ratings into a score and places each task's hours inside its
range: lowest on every factor → each task's min, highest on every factor → each task's max,
half-hours in between. The same file and ratings always give the same hours.

Anything genuinely open (no assignee or team configured, a story that already has
`[Testing]` tasks — skip it or add anyway?) is asked in at most **one** bundled question
round. Then everything is validated with zero board writes — each story really is a User
Story, iteration/area inherited fresh from the story, field values checked against **your
project's real values**, the create pre-validated server-side — and you see **one
consolidated screen**: the file (or the proposal), every story's ratings, score and per-task
hours, the sprint total, and the exact write plan. Nothing has been written yet. A different
hour value or a skipped task at the gate applies to this run only — the file is unchanged.

**One approval** writes everything: the file first (on a first run, created only if no file
exists — never over one), then one atomic create per task, parent link included, so an
unparented `[Testing]` task cannot exist. If anything fails partway you get an exact ledger —
every intended write shown as done (ID + URL) or not done (reason) — and nothing is retried
or cleaned up without you.

**Rebuilding from history.** Once the file exists, past sprints are never read again. To
re-propose it from your board, delete or move `config/estimation.json`; the next run proposes
a new one from the last two closed iterations — or as many as your ask names (for example
`/estimate-sprint read the last 3 sprints`).

## Walkthrough: designing test cases

```
/design-test 12345
```

Claude reads the story's acceptance criteria, breaks them into test conditions, and titles
one test case per condition. Your project's own conventions (persona, journey step map,
setup steps, languages, the qualifier form, extra categories) live in
`.agentex/test-template.md`, scaffolded automatically the first time this runs; anything the
conventions and config can't answer is asked in at most **one** bundled question round.

If your `config/project.json` names the workflow states (`azure.workflow.taskActiveState`,
`taskClosedState`) and the story has a `[Testing] Test Creation` task, Claude first offers to
start that task (one approval for all stories). Without those keys it says so and skips it.

Then it validates with zero board writes — the story really is a User Story, duplicate
titles checked against the board (a duplicate check that *can't* complete blocks — it never
proceeds blind), structured steps compiled to Steps XML by the script — and a fresh
subagent, which has not seen Claude's analysis, reviews the spec against the story: ACs no
case covers, cases no AC asks for, and `TBD` steps without an open question behind them.
You get **one consolidated screen**: the conditions table (with what each case covers), a
compact list of the cases (numbered titles, step counts, any TBD flags, the total), the
reviewer's report as it came back, the duplicate-check results, and the exact write plan.
Ask for the full steps and the same screen comes back with them. Nothing has been written
yet.

**One approval** creates the test cases — one atomic create per case with the **Tested By**
link to the story included, so an unlinked case cannot exist. Partial failures produce the
same exact ledger as above. Claude then reads the story's cases back to confirm every created
case is linked, and, if it started the Test Creation task, proposes the hours since the start
for you to confirm before it records them as completed work and closes the task.

Two settings in the `testDesign` block of `config/project.json` change this flow:
`"approval": "per-story"` gives each story its own screen and approval (a general "go ahead"
approves only the story on screen), and `"independentCoverageCheck": false` turns the review
off and shows a coverage table built from the ledger after writing instead.

## Walkthrough: filing a bug after a run

Once a test/regression run has turned up defects, ask Claude to file them as Azure DevOps
**Bugs**. A single bug-report operation resolves and validates the Azure details behind a
semantic intent — it works without `az` installed, and the PAT comes straight from `.env`.
For each defect Claude:

- resolves everything it can from your config and the run itself (template, parent story,
  assignee options, environment), asking at most **one** bundled question round for anything
  genuinely open,
- validates before touching the board: the parent **User Story** exists, no same-title
  duplicate (a duplicate check that *can't* complete blocks the filing — it never proceeds
  blind), severity/priority and custom picklists checked against **your project's real
  values**, screenshots validated structurally and by a vision pass, then attached with an
  annotated copy ahead of each (red box and label on the defect, a one-line summary
  banner) when the project has playwright-cli,
- then shows you **one consolidated screen**: the validated fields, the recommended
  severity/priority with its reasoning, the evidence list, and the exact write plan —
  nothing has been written yet.

**One approval** executes the writes in a fixed, fail-closed order: upload attachments →
create the Bug → link the parent story (the only relation it ever adds) → set the repro
steps and evidence. If anything fails partway you get an exact ledger — every intended
write shown as done (ID + URL) or not done (reason), with any created IDs always named —
and nothing is retried or cleaned up without you. Optionally the related test case is
marked **Failed** (or a new one created) under the same single approval.

Valid picklist values are cached per project in `.agentex/cache/tracker-fields-ado.json`
(gitignored; commit it by appending `!.agentex/cache/` to `.gitignore`). All three
validating flows — bug filing, estimation, and test design — check their field values
against it before any write. Ask Claude to "refresh the tracker field cache" — the scripts'
`--refresh-fields` flag — after an admin changes your process; if the server ever rejects a
value the cache accepted, Claude shows you the real current options and offers that refresh.

## Walkthrough: analyzing a story before testing

```
/analyze-story 12345
```

Claude reads the story, its thread, the questions already on the QA watchlist for it, the
reference story it names and the other stories of the sprint. It looks for what would block
testing or confuse a user (validations and boundaries, interrupted or asynchronous behaviour,
contradictions, integration failures with no defined end state, missing translations) and
drops what is cosmetic, standard platform behaviour, visible in the design, or clear from
intent. Anything a sibling story, the reference story or an earlier question already answers
is listed as clear, with its source, and never asked again.

You get **one screen** per run: the clear points, the issues ranked Blocker / Major / Minor,
the exact comment (numbered questions with labelled options, blockers first, no severity
labels) and the person it mentions (the story's creator by default), the watchlist entries
it will add (one per question) or resolve, and the `[Testing] Requirement Review` task's
hours, proposed from the time spent and editable. Nothing has been written yet.

**One approval** posts the comment, records each question on the QA watchlist (so
`/design-test` and the reconciliation see it), resolves the answered entries and closes the
task. The story's state never changes. Next step: `/design-test 12345`.

## Walkthrough: where the sprint stands

Ask "scan the board" (or name the stories). Claude reads the sprint once and sorts every story
into a stage: needs test design with development done, needs prep, ready for execution,
blocked on development, in QA, done, or unclear, with counts and process gaps (for example
`[Testing]` tasks but no test cases). It reads the tracker only; the one file it writes is a
scratch file under `.agentex/scratch/board-scan/`, and the report says so. The stages come
from your `azure.workflow` states: an empty key is named in the report, never guessed.

## Walkthrough: what's really left in testing

Ask "what's really left in testing?" or "the bugs on 12345 say fixed, is the story really
done?". For the stories in QA (or the ones you name), Claude checks each bug the board calls
fixed against your local records (the watchlist's retest items and the run reports in
`executions/`): **verified** only with a newer local PASS, otherwise **needs retest**. It
follows up every question still waiting for an answer, parks deferred conditions on the
watchlist, and, for a story that is clear, proposes closing its `[Testing]` tasks with your
hours per task. The story move to `closeOut.state` is shown but left out unless you name it.
Every proposed write waits for **one** approval; the board is re-read before anything is
reported done.

## Reaching Azure resources mid-run

Beyond DevOps, Claude can also read Azure resources directly during a run — logging in, discovering
resources, and checking a deployment, tailing App Service logs, reading a Storage blob or Key Vault
secret, getting AKS credentials — through the `az` CLI, e.g. "check if the latest deployment
succeeded" or "tail the app's logs."

## Quick reference

| Capability | Skill | Reference |
|---|---|---|
| Estimate QA effort (`/estimate-story`, `/estimate-sprint`) | `skills/task-estimation/SKILL.md` | `references/tracker/ado-boards.md` (plugin root) |
| Design test cases (`/design-test`) | `skills/test-design/SKILL.md` | `skills/test-design/references/test-case-mechanics.md`, `references/tracker/ado-boards.md` |
| File bugs (`bug-report-azure`) | `skills/bug-report-azure/SKILL.md` | `skills/bug-report-azure/references/azure-devops.md` (maintenance ownership map) |
| Analyze a story's requirements (`/analyze-story`) | `skills/requirement-analysis/SKILL.md` | `references/question-format.md`, `references/tracker/qa-records.md` |
| Where the sprint stands ("scan the board") | `skills/board-scan/SKILL.md` | `references/tracker/task-lifecycle.md` |
| What's really left in testing | `skills/qa-reconciliation/SKILL.md` | `references/tracker/task-lifecycle.md`, `references/tracker/qa-records.md` |
| Azure resources | `skills/azure-integration/SKILL.md` | `skills/azure-integration/references/azure-cli.md` |

Configuration: see [configuration](./configuration.md)
