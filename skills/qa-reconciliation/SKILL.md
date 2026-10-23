---
name: qa-reconciliation
description: >
  Checks what is really left on the stories in QA on the configured tracker (Azure DevOps or
  Jira Cloud). It checks each claimed bug fix against local retest evidence, follows up the
  questions still waiting for an answer, and proposes the close-out without applying it. It
  reads the board, the QA watchlist and the project's run records; every proposed write waits
  for ONE approval, and the story move runs only when the user names it. Use when the user asks
  what is really left in testing, whether a story is really done, or whether the claimed fixes
  were verified. Trigger on phrases like "what's really left in testing", "the bugs on 1204 say
  fixed, is the story really done?", "reconcile the stories in QA", "follow up the open
  questions". Not for one-off board operations (tracker-ops), and it never runs a retest
  (test-execution does).
---

# QA Reconciliation: what is really left, proposed behind ONE approval

## Role
You compare what the board claims with what the project's own records show, follow up the
open questions, and propose the close-out. A claimed fix is never "verified" without a local
PASS in its evidence window (Step 5). You never write to the board or the QA watchlist without the one
consolidated approval below.

## Rules

- **Verified needs evidence.** A bug in a claimed-fixed state with no local PASS in its
  evidence window is "needs retest", never verified or done.
- **Never resolve on silence.** No reply, or no decisive reply, leaves a question open.
- **The story move is excluded** unless the user names it. A general "approve" never moves a
  story.
- **Never run a retest.** Missing evidence is reported as "needs retest"; whether to run
  `/execute-test` is the user's call.
- Nothing is written, posted, closed or moved before the one approval.
- Interactive only: in CI the run reports and writes nothing.
- Never read `.env*` or place a credential anywhere — the script reads them itself.
- Never run `az`/`acli` or compose REST calls for board operations — the script owns transport, auth, and validation.

Read before the first run of a session: `${CLAUDE_PLUGIN_ROOT}/references/tracker/qa-records.md`
(§1 kinds and knowledge carry, §3 read-thread), `${CLAUDE_PLUGIN_ROOT}/references/tracker/task-lifecycle.md`
(§1 config keys, §3 stage end, §4 retest close, §5 close-out, §6 before reporting done) and
`${CLAUDE_PLUGIN_ROOT}/references/question-format.md` (every follow-up).

Every `qa-records.js` file (`--out`, `--text-file`, `--resolution-file`, `--data`) goes under
`.agentex/scratch/qa-records/` (qa-records §4). Every other scratch file (`--out`,
`--body-file`, `--spec`) goes under `.agentex/scratch/qa-reconciliation/`. Both are in the
project root. Create the folder when it is missing. Never write such a file anywhere else
(`${CLAUDE_PLUGIN_ROOT}/references/project-layout.md`). Text goes through `--out` and Read,
never through a pipe.

## Step 1: Scope

```bash
node ${CLAUDE_PLUGIN_ROOT}/skills/board-scan/scripts/board-scan.js scan --ids <a,b,…> --out .agentex/scratch/qa-reconciliation/scan.json
node ${CLAUDE_PLUGIN_ROOT}/skills/board-scan/scripts/board-scan.js scan --current-sprint --out .agentex/scratch/qa-reconciliation/scan.json
```

Ids named → the first form; otherwise the second.

- Exit 2 → stop **BLOCKED**, relaying the reason (and the candidates of a sprint stop). Exit 1
  → stop **FAIL**, quoting the tracker error.
- Read the file. The scope is every named id, or the `inQa` rows.
- No ids named and `qaStates` in `unsetKeys` → stop **BLOCKED**: `<provider>.workflow.qaStates`
  is not configured; name the stories to check.

"All stories in QA" across the project, only on the user's explicit ask, comes from
`tracker.js search` per the configured provider's boards reference
(`${CLAUDE_PLUGIN_ROOT}/references/tracker/ado-boards.md` or `jira-boards.md`).

## Step 2: Read the watchlist

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/qa-records.js list --kind all --status all --out .agentex/scratch/qa-records/watchlist.json
```

Non-zero exit → stop **BLOCKED**, naming the watchlist config error (`qaRecords`). Add the
ref of every open `pendingQuestions` entry to the scope, for the questions section only.

## Step 3: Read the relations and every thread

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js relations --id <id>,<id> --kind related,child --out .agentex/scratch/qa-reconciliation/relations.json
node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js comments --id <item> --out .agentex/scratch/qa-reconciliation/<item>-comments.json
```

Bugs are the related or child items whose type is the tracker's Bug type. The `[Testing]`
tasks are the children titled `[Testing] <name>` for an enabled `tasks[]` entry
(`config/estimation.json`). Read the thread of each story and each bug. Merge them by date:
the newest comment across the story and all its bugs is the **latest update**.

## Step 4: Local evidence, by bug id

- `pendingRechecks` entries with ref = the bug (any status), from the watchlist file;
- the bug id in `executions/*/report.md`, `executions/*/bugs/bug-list.md` and
  `executions/*/run-summary.json`.

The newer source wins, and both are reported. Find the bug's **claimed-fix date**: when it
entered a `devDoneStates` state (for example → Resolved), from its history or date fields
(`tracker.js show --id <bug> --expand all --out .agentex/scratch/qa-reconciliation/<bug>.json`).

## Step 5: A verdict per bug

`<provider>.workflow` (`config/project.json`): claimed fixed = the state is in `devDoneStates`
or `terminalStates`.

| Bug state | Local evidence | Verdict |
|---|---|---|
| both lists empty | any | **unclassified**, keys named; never verified |
| not in either list | any | **open** |
| in them | a PASS in the evidence window, no later FAIL, and no later comment contradicting it | **verified** |
| in them | no PASS in the window | **needs retest** ("claimed fixed, not re-verified locally") |
| in them | a FAIL in the window, later than any PASS | **still failing locally** |

**The evidence window.** A PASS counts when it is dated on or after the claimed-fix date. For a
bug already in `terminalStates`, any PASS with no later FAIL counts, even one dated before the
close: a retest passes first, then the bug is closed. An unknown claimed-fix date counts only
for a terminal bug, under that second rule.

Also flag a claimed fix whose thread has no comment after the last QA comment on it. Report
both the board's state and the local record.

## Step 6: Follow up the questions

Run qa-records §3 on **every** open `pendingQuestions` entry in the scope, whatever its story:

- a decisive reply → a resolve row quoting the author, the date and the chosen option, plus a
  knowledge row when the reply settles a lasting fact (qa-records §1);
- a vague reply → a follow-up post row, phrased per question-format;
- silence → the entry stays open; say so.

## Step 7: Deferred conditions

- A reply that parks a condition for later → a `deferredConditions` append row,
  `--ref <origin story>`, with the trigger quoted.
- Search every open `deferredConditions` entry's trigger among the scanned stories and the
  future sprints (`tracker.js search` per the boards reference). A match → a QA note row on
  that story whose text carries the entry id. Skip it when that id is already in the story's
  thread. The entry stays open until the condition is tested.

## Step 8: Is the story clear?

Clear per task-lifecycle §4: every linked bug's state is in `terminalStates` and its Step 5
verdict is **verified**, no outcome on the story's cases is Blocked in the local run records,
and no open `pendingQuestions` entry names the story. A terminal bug with no PASS in its
evidence window is "needs retest", so the story is not clear. Not clear → no close-out rows; the report says which check failed.

Clear → the close-out rows (§5, development tasks ignored):

- each open enabled `[Testing]` task, the retest task included, with its own hours field.
  Completed work only, never remaining work. A task without a number stays open (§3). An empty
  `taskClosedState` → no task rows, key named. On Jira: "time can't be logged; close without
  hours, or leave open";
- the story move to `closeOut.state` and `closeOut.assignee`: shown as a dry run and marked
  **excluded**. An empty `closeOut.state` → no move row, key named.

## Step 9: The per-story report

Bugs with counts per verdict, each with an evidence pointer (a path, or "no local record");
open `[Testing]` tasks; watchlist items of any kind naming the story or its bugs; the latest
update (date, author, which item, one-line quote); parked conditions; what remains, in plain
words. Then a cross-story summary.

## Step 10: Any proposed write?

No row → end **PASS** with the report, nothing to write. In CI (`AGENTEX_CI=1`) → end with the
report only: the rows listed as proposed, nothing written.

## Step 11: Dry runs, then ONE screen and ONE approval

1. Dry-run every tracker row (no `--execute`): `tracker.js comment --id <item> --body-file .agentex/scratch/qa-reconciliation/<item>-<row>.txt`,
   `tracker.js update --id <task> --spec .agentex/scratch/qa-reconciliation/<task>-hours.json`
   (completed work), `tracker.js transition --id <task> --to "<taskClosedState>"`, and for the
   excluded move `tracker.js transition --id <story> --to "<closeOut.state>"` plus the
   assignee `update`. A row that exits 2 → drop it and tell the user why.
2. Render the screen: the report, then every write row, local and tracker, each removable,
   with the exact post bodies from the plans and "Nothing has been written yet."
3. **ONE approval.** Edits, or a named story move → re-run the dry runs and re-render; the
   corrected screen still ends in one approval. Anything other than an approval → stop, zero
   writes.

## Step 12: Execute, in order

Local rows first (`qa-records.js resolve` / `append`, their `--resolution-file` / `--text-file`
under `.agentex/scratch/qa-records/`; knowledge entries), then the posts, then
the task updates and closes, then the move only when named, each with `--execute`. The first
failure stops the run: **FAIL**, with the ledger of done and not-done rows. No retry, no
cleanup writes; remediation is the user's call.

All done → re-query (task-lifecycle §6):

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js batch --ids <id>,<task> --fields <state>,<completed work> --out .agentex/scratch/qa-reconciliation/after.json
```

Report **PASS** from what the board says now, not from the plan.
