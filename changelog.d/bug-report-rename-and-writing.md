### Changed

- **`bug-report-azure` is now `bug-report`.** It always filed bugs on Azure DevOps *or* Jira (whichever `config/project.json` configures); the name said Azure only. The old name is removed: anything that calls `agentex:bug-report-azure` must switch to `agentex:bug-report`.
- **Bugs are shorter and easier to read.** `SKILL.md` gains "Writing the bug — short by rule": a length limit per field and ≤ 150 words for the body. The repro now reads Summary → Test Environment → Preconditions → Steps → Expected/Actual → Evidence, with a blank line above every section; the unlabeled timestamp banner is gone (the run time is now the first Evidence line, `Found: …`), and the environment moved from the bottom row to the top.

### Added

- `create-bug.js` spec fields: `preconditions` (state or data needed to start the case), `evidence` (shared list, rendered last) and `caseEvidence` (one list per case). `expected`/`actual` accept equal-length arrays for several cases, rendered Expected 1 / Actual 1 / Evidence 1 …; unequal counts block the dry run before any tracker call. Same on Jira (ADF).
