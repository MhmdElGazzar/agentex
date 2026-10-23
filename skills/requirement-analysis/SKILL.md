---
name: requirement-analysis
description: >
  Analyzes User Stories on the configured tracker (Azure DevOps or Jira Cloud) for requirement
  gaps before testing: the real gaps ranked by severity, nothing a sibling, the reference story
  or an earlier question already answers, drafted as decision-ready questions. ONE approval
  posts the exact comment mentioning the story's creator, records each question on the QA
  watchlist and closes the Requirement Review task. Use when a story's acceptance criteria
  should be reviewed for gaps, ambiguities or contradictions, when the user asks what to ask
  the product owner before testing, or on /analyze-story. Trigger on phrases like "review
  story 1204's ACs for gaps before we test", "what is unclear in this story", "what should we
  ask the PO before testing". Not for designing test cases (test-design), and not for one-off
  board operations such as a single comment (tracker-ops).
---

# Requirement Analysis: the gaps worth asking, posted behind ONE approval

## Role
You read a User Story the way a tester about to test it would, find the points that block
testing or would confuse a user, drop everything already answered, and post the rest on the
story as decision-ready questions to its creator. You never write to the board or the QA
watchlist without the one consolidated approval below, and you never change a story's state.

## Rules

- Never change a story's state.
- Never read `.env*` or place a credential anywhere — the script reads them itself.
- Never run `az`/`acli` or compose REST calls for board operations — the script owns transport, auth, and validation.
- Nothing is posted, appended, resolved or closed before the one approval; a mention is shown
  as the dry run resolved it, never paraphrased.
- Interactive only: in CI the run reports and writes nothing.
- The watchlist entry shape is fixed: kind `pendingQuestions`, `--ref` = the story id, one
  entry per posted point.

Every tracker operation goes through the bundled scripts, which resolve the configured
tracker (the `azure` or `jira` block in `config/project.json`) and read credentials from
`.env` themselves:

- `${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/create-cases.js story --id <id>`: the
  story, the reference story and sibling text (description and acceptance criteria as HTML).
- `${CLAUDE_PLUGIN_ROOT}/skills/task-estimation/scripts/create-tasks.js stories --current-sprint`:
  the sprint's stories, for the sibling check.
- `${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js`: `comments`, `relations`, `comment`, `update`,
  `transition`, `batch` (subcommands as in `${CLAUDE_PLUGIN_ROOT}/skills/tracker-ops/SKILL.md`).
- `${CLAUDE_PLUGIN_ROOT}/scripts/qa-records.js`: the QA watchlist.

Read before the first run of a session:
`${CLAUDE_PLUGIN_ROOT}/references/question-format.md` (rules 1–6 for every posted point),
`${CLAUDE_PLUGIN_ROOT}/references/tracker/qa-records.md` (§3, the read-thread procedure) and
`${CLAUDE_PLUGIN_ROOT}/references/tracker/task-lifecycle.md` (§1 config keys, §3 stage end,
§6 before reporting done).

Every `qa-records.js` file (`--out`, `--text-file`, `--resolution-file`, `--data`) goes under
`.agentex/scratch/qa-records/` (qa-records §4). Every other scratch file (`--out`,
`--body-file`, `--spec`) goes under `.agentex/scratch/requirement-analysis/`. Both are in the
project root. Create the folder when it is missing. Never write such a file anywhere else
(`${CLAUDE_PLUGIN_ROOT}/references/project-layout.md`).

Note the start time when the skill begins: the Requirement Review hours are proposed from it.

## Step 1: Which stories

The story ids come from the command's arguments or the user's message. None given → ask
which story ids to analyze. No ids in the answer → stop: nothing read.

## Step 2: Read each story

```bash
node ${CLAUDE_PLUGIN_ROOT}/skills/test-design/scripts/create-cases.js story --id <id>
```

- No story readable → stop **BLOCKED**: no readable story, with each script error named.
- Some unreadable (not a User Story, or exit 1) → tell the user which ids are dropped and why,
  and go on with the rest.

## Step 3: Check the analysis settings

Read `<provider>.analysis` from `config/project.json` (`<provider>` = the configured block,
`azure` or `jira`). It is optional; absent keys take their defaults:

| Key | Default | Meaning |
|---|---|---|
| `commentHeader` | `""` → "Requirement analysis: points to confirm before testing" | the comment's first line |
| `commentLanguage` | `"en"` | the language the points are written in |
| `mention` | `"createdBy"` | who `--mention` names; `""` = no mention |

An unknown key, or a value that is not a string → stop **BLOCKED**, naming the key. Never
guess a value. Also read `<provider>.workflow.taskClosedState` (`config/project.json`) and
`tasks[]` (`config/estimation.json`; no file → the starter tasks) for Step 9.

## Step 4: Read the history and the live thread (per story)

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/qa-records.js list --kind pendingQuestions --ref <id> --status all --out .agentex/scratch/qa-records/<id>-history.json
node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js comments --id <id> --out .agentex/scratch/requirement-analysis/<id>-comments.json
```

- The watchlist read exits non-zero → stop **BLOCKED**, naming the watchlist config error
  from the message (`qaRecords` in `config/project.json`).
- The thread read fails → stop **BLOCKED**, quoting the error: without the live thread a point
  could be asked twice.
- Read both files. For every open entry, run qa-records §3 (read-thread) on the live thread:
  decisive reply, vague reply, or silence.

Text always goes through `--out` and Read, never through a pipe, which can drop non-ASCII.

## Step 5: Read the reference story and the siblings (per story)

1. **Reference story.** When the story's text names another story as its reference, read it
   with `create-cases.js story --id <reference>`. Unreadable → tell the user and skip dedup
   step 1 for it.
2. **Siblings.** Read the sprint once for all stories:
   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/skills/task-estimation/scripts/create-tasks.js stories --current-sprint
   ```
   Blocked (exit 2: several open sprints, a team required) or failed → tell the user the
   sibling check is skipped and why, and go on. Ok → from the titles and states, pick the
   siblings whose topic matches a point and read each with `create-cases.js story --id`.

## Step 6: Analyze

**Framework.** Five lenses. Raise a point only if it blocks testing or would confuse a user:

1. cross-field validations and exact boundaries;
2. state, and asynchronous or interrupted behaviour;
3. contradictions, and business-specific off-happy-path cases;
4. integration failures with no defined end state, and undefined timeouts;
5. missing translations for new non-standard text.

**Common-sense filter.** Drop, before drafting:

1. cosmetic typos or punctuation differences;
2. standard platform behaviour (generic server errors, browser navigation) unless the story
   customises it;
3. layout and visual states when a design link is present: focus on behaviour, data mapping,
   ordering and hidden edges;
4. points clear from intent even when not written as Given/When/Then.

**Severity.** Blocker = no cases or development can start without it. Major = it would cause
test gaps, user-experience trouble or data inconsistency. Minor = a clarification, used
rarely. Severity orders the points and drives the filter. It is shown on the screen and never
written in the comment.

## Step 7: Dedup, in this order

1. **Reference story** answers it → move it to Clear with "covered by <id>".
2. **A sprint sibling** fully answers it → Clear, citing the sibling id and its wording. A
   partial answer → keep the point, name the sibling and quote it.
3. **Watchlist and live thread.** A resolved entry → Clear, citing its resolution. An open
   entry → never re-ask it; list it as "already asked <date>, awaiting reply". Its §3 result
   from Step 4: a decisive reply → a resolve row on the screen. A vague reply may be re-asked
   only when it is sharpened with new evidence; the old entry then gets a resolve row
   "re-asked on <date>".

## Step 8: Draft the comment (per story)

The first line is `commentHeader`, or the default above. Then the numbered points, each per
question-format rules 1–6 (scenario, two or three labelled options, a real question; one
decision per point; real options only; the evidence named; what is clear stated once as an
assumption), blockers first, in `commentLanguage`, with no severity labels. Write it to
`.agentex/scratch/requirement-analysis/<id>-comment.txt`. A story with no points gets no
comment.

## Step 9: Find the Requirement Review task (per story)

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js relations --id <id>,<id> --kind child --out .agentex/scratch/requirement-analysis/children.json
```

Find `[Testing] Requirement Review` among the children by its `tasks[]` name (matched by
task key: the normalized name, case-insensitive). This stage has no task-lifecycle §2
precondition, no story move and no activation write. A disabled or absent task, no matching
child, an already closed task, an empty `taskClosedState`, or a failed read → no task row;
say so, naming the key or the story.

## Step 10: Anything to write?

Nothing to post, resolve or close → end **PASS** with the report (Step 13), nothing posted.

In CI (`AGENTEX_CI=1`, no human in the loop) → end with the report only: every planned write
listed as planned, nothing written.

## Step 11: Dry runs, then ONE screen and ONE approval

1. **Dry-run every board write** (no `--execute`):
   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js comment --id <id> --body-file .agentex/scratch/requirement-analysis/<id>-comment.txt --mention <analysis.mention>
   node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js update --id <task> --spec .agentex/scratch/requirement-analysis/<task>-hours.json
   node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js transition --id <task> --to "<taskClosedState>"
   ```
   An empty `mention` → omit `--mention`. The hours spec sets completed work only
   (`{ "fields": { "Microsoft.VSTS.Scheduling.CompletedWork": <hours> } }` on Azure DevOps);
   never set remaining work. On Jira there is no hours update: time is a worklog the tracker
   CLI does not write.
   - The mention does not resolve, or is ambiguous (exit 2 with candidates) → ask who to
     mention, listing the candidates, or whether to post with no mention. The answer → re-run
     the dry run. No answer → stop: nothing written. Never post a bare "@".
   - Any other exit 2 → stop **BLOCKED**, naming the reason.
2. **Render the one screen**, one block per story:
   - **Clear** (brief), with what each cleared point was covered by;
   - **Issues**, numbered, each with its severity;
   - a **status table**: new / already asked <date> / answered by <ref>;
   - the **exact comment** from the dry-run plan and "mentions <displayName>" (the person the
     dry run resolved);
   - the **watchlist rows**: the appends, one per point, each with the text
     `Story <id>, point <n>: <question>` (planned only); the resolves, each with its resolution;
   - the **Requirement Review row**: the hours proposed from the elapsed time, editable. On
     Jira: "time can't be logged; close without hours, or leave open";
   - **"Nothing has been written yet."**
3. **ONE approval** for the whole screen: the posts, the appends, the resolves and the task
   closes. Edits → redraft (Step 8) and re-render the screen; the corrected screen still ends
   in one approval. A general "go" approves the whole screen. Anything other than an approval
   → stop, zero writes.

## Step 12: Execute, in this order (per story)

1. **Post** (only when a comment is planned): the approved dry run, re-run with `--execute`.
   Exit 1 or 2 → stop **FAIL**: comment not posted, nothing else written.
2. **Record** each posted point: write its text to
   `.agentex/scratch/qa-records/<id>-point-<n>.txt`, then
   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/scripts/qa-records.js append --kind pendingQuestions --ref <id> --text-file .agentex/scratch/qa-records/<id>-point-<n>.txt
   ```
   Exactly one append per posted point, none for a dropped or duplicate point. Exit 1 or 2 →
   stop **FAIL**: the comment is posted; name the points left unrecorded.
3. **Resolve** each approved entry:
   `qa-records.js resolve --kind pendingQuestions --id <entry> --resolution-file .agentex/scratch/qa-records/<entry>-resolution.txt`.
   Exit 1 or 2 → stop **FAIL**, naming the unresolved entries; the rest are kept.
4. **Close the task** (only when approved): `update` (completed work, not on Jira), then
   `transition --to "<taskClosedState>"`, each with `--execute`. Exit 1 or 2 → end: the
   comment **PASS**, the task close **FAIL**, the task named.

A partial result is a failure: name exactly what landed. No retries, no cleanup writes;
remediation is the user's call.

## Step 13: Re-query and report

Re-query the board (task-lifecycle §6):

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js batch --ids <id>,<task> --fields <state>,<completed work> --out .agentex/scratch/requirement-analysis/after.json
```

Report from the ledger and the board, not from the plan: per story the posted comment, the
created watchlist entry ids, the resolved entries, the task state. End with the next step:
`/design-test <ids>`.
