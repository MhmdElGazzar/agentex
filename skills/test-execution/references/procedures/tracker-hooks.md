# Procedure: tracker hooks (specs linked to a story)

A spec that carries `Story: <id>` links the run to a story on the configured tracker. The
hooks move the story into test, prepare the test plan, record each mapped case's outcome, and
close the `[Testing] Test Execution` task with the hours the run measured. Everything goes
through one start approval (**Gate S**) for the run and one close approval (**Gate E**) per
story.

The shared rules come from `${CLAUDE_PLUGIN_ROOT}/references/tracker/task-lifecycle.md`:
config keys (§1), stage start (§2), stage end (§3), retest close (§4), close-out (§5),
re-query (§6), interactive only (§7). This file says how test-execution applies them. Every
state is a config key under `<provider>.workflow` in `config/project.json`, never a name
written here.

**The test verdicts never depend on a tracker path.** Every tracker failure skips only its
own part, the run and its report go on, and the reason is named in the report's `## Tracker`
section. A tracker path never ends as a silent stop or a guessed PASS.

Scripts (run from the project root; each prints one JSON line):
- `${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js`: `show`, `relations`, `batch`, `update`,
  `transition`. Text you will read goes through `--out .agentex/scratch/tracker/<name>.json`
  (scratch rules: `${CLAUDE_PLUGIN_ROOT}/references/project-layout.md`).
- `${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/testplan.js`: `ensure-plan`,
  `ensure-suite --type requirement`, `record`.
- `${CLAUDE_PLUGIN_ROOT}/skills/test-execution/scripts/tracker_proposal.js`: outcomes and hours.
- `${CLAUDE_PLUGIN_ROOT}/scripts/qa-records.js`: the retest-close check
  (`${CLAUDE_PLUGIN_ROOT}/references/tracker/qa-records.md`).

Every write runs first as a dry run (no `--execute`). `--execute` runs only after the gate
that holds it is approved.

## 1. Gating

1. **CI mode** (`/execute-test ci …`, `AGENTEX_CI=1`): `Story:` and `TestCase:` are inert.
   Make no tracker read and run no hook. The report carries one line: "Tracker hooks: off in
   CI." Stop reading this file.
2. **Read the links.** `spec_drivers.js` (the run's first call) reports them under its
   top-level `tracker` key, keyed by spec path: `{story?, caseIds, invalid?:[{field, value,
   reason}]}`. No `tracker` key means no spec is linked.
3. **Hooks on?** Only when at least one spec has a valid `story` **and** a tracker is
   configured (`config/project.json` has an `azure` or a `jira` block). Otherwise run exactly
   as today with no tracker read. The report names each `invalid` Story value with its
   reason, and says when specs carry a story but no tracker is configured.
4. **Stories of the run.** Group the specs by `story`. A spec with an invalid Story is
   named in the report and runs without hooks; the valid stories go on.

## 2. When each part runs

| Part | Sequential | Parallel |
|---|---|---|
| Reads (§3) and the plan part (§4) | During PLAN, before its ⏸ | At PRESENT, after the merged summary is shown |
| Gate S (§5) | Inside the PLAN ⏸ | At PRESENT, after the reads |
| Gate S writes (§6) | First thing in EXECUTE, before `init_run.js` | Right after Gate S |
| Proposal, reads, Gate E (§7–§9) | End of REPORT, after `run-summary.json` is written | At PRESENT, after the Gate S writes |
| Gate E writes, re-query, `## Tracker` (§10–§11) | After Gate E | After Gate E |

In parallel mode nothing touches the tracker before PRESENT: no read, no write, no question.
Executors never have a tracker step. Both modes end with the same board and the same artifacts.

## 3. Reads, per story

1. The story: `tracker.js show --id <story> --out …`, for its state and iteration path.
2. Its children: `tracker.js relations --id <story> --kind child --out …`, to find the
   `[Testing]` tasks.
3. Its tested-by cases (Azure DevOps only; Jira refuses `tested-by`):
   `tracker.js relations --id <story> --kind tested-by --out …`.

**A read or config error** (exit 1 or 2): hooks off for this story. Keep the reason and go to
§12.

**State check.** The story's state must be in `devDoneStates` or in `qaStates` (a re-run of a
story already in QA passes). Otherwise, including when both keys are empty, hooks are off for
this story: name the state found and the two keys, and go to §12. The run continues: a
tracker state never makes a verdict wrong.

## 4. The plan part, per story

- **Jira** (`testPlans: false`, `${CLAUDE_PLUGIN_ROOT}/references/tracker/capabilities.md`):
  the plan, the suite, cases to Ready and the outcome records are not expressible. Mark them
  so for Gate S and go to §5. Never call `testplan.js`; nothing is substituted.
- **`azure.testPlanId` set:** that is the plan. Dry-run
  `testplan.js ensure-suite --plan <id> --type requirement --requirement <story>`.
- **`azure.testPlanId` not set:** the plan is named after the sprint leaf, the last segment of
  the story's iteration path.
  - **No leaf** (the path is the project root only): the plan part is skipped and named.
  - **A leaf:** dry-run `testplan.js ensure-plan --name "<leaf>" --iteration "<iteration
    path>"`, adding `--area "<azure.areaPath>"` when it is set.
    - exit 2 `ambiguous-plan` (with the ids) or `cannot-prove-absent`: the plan part is
      skipped and named.
    - exit 0, `exists: true`: dry-run `ensure-suite` in that plan, as above.
    - exit 0, `exists: false`: the plan is to be created. The suite row reads "requirement
      suite for story <id>, created in the new plan". Its `ensure-suite` runs after the
      plan exists (§6).
- Any other exit 2 from these dry runs skips the plan part and names the reason.

## 5. Gate S: the start batch, ONE approval

Build the rows for every hooked story, in execution order:

1. **Story → `inTestState`** (`tracker.js transition`). Skipped when the story is already in
   `qaStates`.
2. **`[Testing] Test Execution` → `taskActiveState`, with the assignee.** Find the task among
   the children by its `taskKey` from `config/estimation.json` `tasks[]` (no file: the starter
   tasks). Disabled or absent: there is no task to move, so name it. The assignee is
   `<provider>.assignee`. More than one candidate, or none, puts the question inside Gate S;
   never pick one.
3. **The plan and the requirement suite** from §4 (found, or to be created), or its skip line.
4. **Cases → `testCaseReadyState`** (`tracker.js transition`): only the case ids this run's
   specs declare for the story. Read their states with `tracker.js batch --out …` and skip
   those already in `testCaseReadyState` or in `terminalStates`. A declared case that is not
   among the story's tested-by cases is named: its record will be skipped as `no-test-point`.

An empty workflow key skips only its own row; name the key (task-lifecycle §1). Show each row
as its dry run.

Present it as one consolidated approval for the whole start batch:
- **Sequential:** inside the PLAN ⏸, below the scenario plan. The one answer approves the plan
  and approves or declines the batch.
- **Parallel:** at PRESENT, after the merged summary.
- **Jira:** tell the user here that the plan, suite, Ready and records are not expressible,
  and ask: continue without them, or decline the batch.

Then:
- **Approved** (on Jira: continue without them): go to §6.
- **Declined:** nothing is written on the tracker. The tracker part ends here for every
  story: no proposal and no Gate E. A sequential run still executes as usual. The
  `## Tracker` section says "Gate S declined: nothing written on the tracker."

## 6. Gate S writes

Run the approved rows with `--execute`, in this order: the story transition, the task
transition and assignee update, `ensure-plan`, `ensure-suite` (with the new plan's id when the
plan was created), the case transitions.

- **exit 1 or 2:** keep the ledger line verbatim, skip the writes that depend on the failed
  one (the suite after a failed plan, the assignee after a failed task move), and carry on
  with the rest.
- **Then:** sequential goes on to `init_run.js` and EXECUTE as today. Parallel goes to §7.

## 7. The proposal

Once `run-summary.json` is written, run

```
node ${CLAUDE_PLUGIN_ROOT}/skills/test-execution/scripts/tracker_proposal.js --summary executions/execu_<ts>/run-summary.json
```

Never compute an outcome or an hour yourself.

- **exit 2:** the tracker part is BLOCKED. Name its error in the `## Tracker` section. No
  Gate E is offered, and the run's report stays as it is.
- **exit 0:** per story it gives `records` (`{caseId, outcome, scenarios}`), `notRecorded`
  (unsettled scenarios: flaky, notrun, viewMismatch), `unmapped` (scenarios without
  `caseIds`), `shareMs` and `hours`. It also gives the run's `unattributedMs`.

## 8. Before Gate E, per story

1. **The Test Execution task's current completed work** (`tracker.js show --id <task>
   --out …`; on Azure DevOps `Microsoft.VSTS.Scheduling.CompletedWork`). On Jira, hours are
   not loggable (task-lifecycle §3.4).
2. **The retest-close check** (task-lifecycle §4): the story's linked bugs and their states,
   any Blocked outcome among this story's `records`, and open pending questions
   (`qa-records.js list --kind pendingQuestions --ref <story>`).
3. **Dry runs of the rows:**
   - Each record: `testplan.js record --plan <plan> --testcase <caseId> --outcome <outcome>`.
     exit 2 `no-test-point` skips that row, named. With the plan part skipped, or on Jira, no
     record row exists, named.
   - The Test Execution task: `tracker.js update` with completed work = current + `hours`,
     then `tracker.js transition` to `taskClosedState`.
   - **Retest close**, only when §4 holds **and** this run found no defect for the story:
     `[Testing] Bug Review and Retest` with a proposed 0 h added, then to `taskClosedState`.
   - **Close-out** (task-lifecycle §5), only when every enabled `[Testing]` task is then in
     `taskClosedState`: the story to `closeOut.state`, assigned to `closeOut.assignee`.

## 9. Gate E: ONE approval per story

Show, for the story:
- the records (case, outcome, the scenarios behind it), then `notRecorded` and `unmapped` as
  listed and not recorded;
- the Test Execution row with both parts of the hours, as in "completed work: 3 h existing +
  1.25 h this run = 4.25 h", and its move to `taskClosedState`;
- the retest-close and close-out rows when they hold;
- every skipped row with its reason.

Each row is its dry run. Remaining work is never set and never offered.

On Jira, say that hours are not loggable and ask: close the task without hours, or leave it
open. Nothing is written in their place.

The user may decline single rows.
- **Hours edited:** rebuild the Test Execution row with the new value and show Gate E again.
- **Approved:** go to §10 with the approved rows.
- **Declined:** nothing is written for this story. Go to §11, which lists the declined rows.

## 10. Gate E writes and the re-query

Run the approved rows with `--execute`, in this order: the records, the completed-work
update, the task transition, the retest-close rows, the close-out.

- **exit 1 or 2:** keep the ledger line verbatim and skip the rest of this story's rows.
- **Then re-query** (task-lifecycle §6): `tracker.js batch --ids <story, its tasks, its cases>
  --fields <state, completed work> --out .agentex/scratch/tracker/execute-test-<story>.json`.
  Report what the board says now, not what was planned.

## 11. The `## Tracker` section of report.md

Append it to `report.md` per story:
- the board as re-read: story state, task states with completed work, and the recorded
  outcomes from `testplan.js`'s output;
- rows skipped, with their reason (empty key, absent task, `no-test-point`, plan part
  skipped);
- rows declined, and ledger lines of failed writes;
- `notRecorded` and `unmapped` scenarios, and the `unattributedMs` time.

## 12. Skips: only that part stops

| Condition | Skipped | Named in `## Tracker` |
|---|---|---|
| Story unreadable, or a config error | Every hook for that story | The error |
| Story not in `devDoneStates` and not in `qaStates` | Every hook for that story | The state found and the two keys |
| No sprint leaf and no `azure.testPlanId` | Plan, suite and records | "plan part skipped: no sprint leaf" |
| `ensure-plan` ambiguous or cannot prove absent | Plan, suite and records | The reason and the ids |
| An empty workflow key | Its own row | The key |
| A case with no test point | That record | `no-test-point` and the case |
| A write fails | The writes that depend on it | The ledger line |

When hooks are off for a story, the run goes on and the story is listed in the
`## Tracker` section with its reason.
