### Added
- **`/analyze-story` and the `requirement-analysis` skill.** Review a User Story's acceptance
  criteria for the gaps that block testing, ranked Blocker, Major or Minor, with nothing
  already answered by the reference story, a sprint sibling, the QA watchlist or the live
  thread. One approval posts the questions as a single comment that mentions the story's
  creator (or `<provider>.analysis.mention`), records each posted point on the QA watchlist
  as a pending question, and can close the Requirement Review task with hours. A decline
  writes nothing, and a CI session only reports.
- **`board-scan` skill.** "Scan the board" sorts every story of the sprint into one of seven
  stages (needs design with dev done, needs prep, ready for execution, blocked on dev, in QA,
  done, unclear), reading the tracker only. The classifier is a script
  (`skills/board-scan/scripts/board-scan.js`): one sprint read, the Tested By count per story,
  the `[Testing]` task states and the watchlist counts. An unset workflow key skips only the
  rules that use it and is named; with no story-state key set it stops before any request.
  On Jira, where the test-case count cannot be read, the Test Creation task state stands in
  and the report says so.
- **`qa-reconciliation` skill.** "What is really left in testing" checks each claimed fix
  against local evidence (retest records and execution reports), never calls a fix verified
  without a newer local PASS, follows up every open question, and proposes the close-out
  behind one approval. The story move is shown but excluded unless you name it.
- **`<provider>.analysis` config block** (`commentHeader`, `commentLanguage`, `mention`),
  read by requirement-analysis only. Documented in `docs/configuration.md`.
- Evals for the three new skills (3 trigger and 5 discipline cases).

### Changed
- The release-gate planner maps the three new skills and `/analyze-story` to the tracker lane,
  so they no longer force the full gate.
- Three references that were dormant (requirement analysis, board scan and QA reconciliation
  material) are now linked from the new skills.
- README feature row and architecture map list the new command and skills; the Azure DevOps,
  Jira and configuration docs gain the matching sections, including the Jira limitation on the
  test-case count.
