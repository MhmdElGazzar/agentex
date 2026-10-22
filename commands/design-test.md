---
description: Design test cases for User Stories on the configured tracker — Azure DevOps or Jira — analyze ACs into test conditions, create titled test artifacts with structured steps (ADO Test Cases linked Tested By; on Jira the issue type the user chooses, linked back to the story), all behind ONE consolidated approval. Pass one or more story IDs.
---

Use the **test-design** skill to design and create test cases on the configured tracker
(Azure DevOps or Jira).

Story IDs / scope: $ARGUMENTS

- All board reads and writes go through the skill's bundled scripts
  (`skills/test-design/scripts/create-cases.js`; `testplan.js` for plan/suite/run work —
  ADO only, it refuses Jira configs upfront; `scripts/tracker.js` for the `[Testing]` task) —
  never `az` or `acli`, never hand-composed REST. Org/site/project/credentials resolve from
  the project's config and `.env` by the scripts themselves, for whichever tracker is
  configured.
- Read the project conventions from `./.agentex/test-template.md`; if it doesn't exist,
  scaffold it from the skill's template and ask the user to fill it in before designing.
- Read the run settings (`create-cases.js settings`): the approval mode (`consolidated` by
  default, or `per-story`) and whether the independent review runs (on by default). A
  malformed `testDesign` block stops the run, naming the key.
- Start each story's `[Testing] Test Creation` task when the project's workflow keys and
  task list allow it (one approval for all tasks); otherwise say it is skipped and go on.
- Fetch each story with `create-cases.js story --id <id>`, map its ACs to test conditions
  per the skill, and bundle anything genuinely unresolvable (feature not in the map,
  missing persona/assignee/qualifier form — and on Jira the what-to-create artifact choice,
  since Jira has no native Test Case type) into at most ONE question round.
- Validate with the dry run, have a fresh subagent review the spec against the story, then
  show ONE consolidated screen — the conditions table, the compact case list (numbered
  titles, step counts, TBD flags, total), the reviewer's report as it is, the
  duplicate-check results, and the exact write plan (Tested By inline on ADO; create + link
  intents on Jira) — and wait for the user's approval before running `--execute`. Never
  write without it. In per-story mode each story gets its own screen and its own approval,
  and a general reply approves only the story on screen.
- After writing, check with `create-cases.js cases --story` that every created case is
  linked to its story, then propose the hours for the Test Creation task and close it only
  for the hours the user confirms.
