---
description: Analyze User Stories on the configured tracker (Azure DevOps or Jira) for requirement gaps before testing — the real gaps ranked by severity, with nothing already answered by a sibling, the reference story or an earlier question. ONE approval posts the questions on the story mentioning its creator and records each on the QA watchlist. Pass one or more story IDs.
---

Use the **requirement-analysis** skill to analyze the stories for requirement gaps on the
configured tracker (Azure DevOps or Jira).

Story IDs: $ARGUMENTS

- With no story IDs, the skill's first step asks which stories to analyze.
- Follow the skill exactly: its reads, its analysis and dedup, ONE consolidated screen, and
  the user's one approval before any post, watchlist append or task close. Never write
  without it, and never change a story's state.
- After the report, the next step is `/design-test <ids>`.
