---
name: board-scan
description: >
  Sorts every story in the current sprint, or the named stories, on the configured tracker
  (Azure DevOps or Jira Cloud) into a QA stage: needs test design with development done, needs
  prep, ready for execution, blocked on development, in QA, done, or unclear, with counts and
  process-gap notes. Reads the tracker only, through one bundled script, and writes nothing
  but one scratch file. Use when the user asks where the sprint stands for QA, which stories
  still need test design, what is ready to test, or to scan the board. Trigger on phrases like
  "scan the board", "what stage is every story in this sprint at?", "which stories are ready
  for testing", "QA status of the sprint". Not for one-off board operations (tracker-ops), and
  not for checking what is really left on the stories in QA (qa-reconciliation).
---

# Board Scan: every story in a QA stage, tracker read only

## Role
You sort the sprint's stories into QA stages and report them. The classification is the
bundled script's, never yours. You never write to the tracker or the QA watchlist.

## Rules

- **Tracker read only.** Never post, update, transition or link anything, and never resolve
  a watchlist entry. A request to move or change stories is outside this skill: say the scan
  is read only and name no target state.
- **Never guess a state.** An unset workflow key is named in the report, and the rules that
  need it are skipped by the script.
- The one file written is the script's `--out` scratch file, and the report names it.
- Never read `.env*` or place a credential anywhere — the script reads them itself.
- Never run `az`/`acli` or compose REST calls for board operations — the script owns transport, auth, and validation.

## Step 1: Run the scan

Story ids named → scan them. Otherwise → scan the current sprint.

```bash
node ${CLAUDE_PLUGIN_ROOT}/skills/board-scan/scripts/board-scan.js scan --ids <a,b,…> --out .agentex/scratch/board-scan/scan.json
node ${CLAUDE_PLUGIN_ROOT}/skills/board-scan/scripts/board-scan.js scan --current-sprint [--team "<name>"] [--sprint "<name>"] --out .agentex/scratch/board-scan/scan.json
```

The `--out` file lives under `.agentex/scratch/board-scan/` in the project root. Create the
folder when it is missing, and never write it anywhere else
(`${CLAUDE_PLUGIN_ROOT}/references/project-layout.md`). On exit 0 stdout carries only
`{ok, out, bytes, counts}`; on exit 1 or 2 it carries the `reason` and the message.

- **Exit 2, several open sprints** (the `stop` lists the candidates) → ask which sprint, listing
  them. The answer → re-run with `--sprint "<name>"`. No answer → stop: nothing classified.
- **Exit 2, any other reason** (bad usage, `workflow-unset`, a team required, a config error)
  → stop **BLOCKED**, naming the reason and the config key from the message.
- **Exit 1** → stop **FAIL**, quoting the tracker error.
- **Exit 0** → Step 2.

## Step 2: Read the result

Read the `--out` file (UTF-8 JSON, never through a pipe). It holds `scope`, `unsetKeys`,
`notes`, `buckets`, `counts` and `processGaps`. A row is
`{id, title, state, url, testCases|null, proxy?, testingTasks, requirementReview, questions, reason}`.

## Step 3: Report

**Header.** The scope (sprint or ids). When there are notes, they go here, at the top:

- every key in `unsetKeys`, with "not configured: the rules that need it were skipped";
- a `{reason: 'capability', flag: 'relations.testedBy'}` note (Jira): "test cases can't be
  counted on this tracker (`relations.testedBy`); the Test Creation task state stands in, and
  rows marked proxy use it";
- `watchlistError`: "the QA watchlist could not be read: <message>; question counts are
  unknown", never shown as zero.

**Buckets, in this order**, each with its stories (id, title, state, the test-case count or
"proxy") and its count:

1. `needsDesignDevDone`: no test cases, development done (the most urgent prep);
2. `needsPrep`: no test cases, development in progress;
3. `readyForExecution`: test cases exist, a `[Testing]` task is not finished, development done;
4. `blockedOnDev`: test cases or `[Testing]` tasks exist, development still in progress;
5. `inQa`: in a QA state. Point to **qa-reconciliation** for what is really left on them;
6. `done`: every enabled `[Testing]` task finished;
7. `unclear`: each with its `reason` (what is missing or contradictory, unset keys included).

Then the total.

**Footnotes** per story, from `requirementReview` (the Requirement Review task state) and
`questions` (open and resolved watchlist questions). **Process gaps**: every `processGaps` row,
in plain words.

**Footer**, exactly: "Tracker: read only. Written: `<out file>` (scratch)."
