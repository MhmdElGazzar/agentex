### Added
- **`/execute-test` updates the story it tests.** A spec can name its story with a
  `Story: <id>` header and the test cases each scenario covers with `TestCase: <id>, …`
  lines. In an interactive run with a tracker configured, one approval before the run (Gate S)
  moves the story to `inTestState`, starts and assigns the `[Testing] Test Execution` task,
  finds or creates the test plan (`azure.testPlanId`, else one named after the story's
  sprint) with the story's requirement suite, and moves this run's cases to
  `testCaseReadyState`. One approval per story after the run (Gate E) records each case's
  outcome in that plan, adds this run's hours to the task's completed work and closes it,
  and, when they hold, closes the retest task and proposes the story's close-out. The board
  is then read again and `report.md` gains a `## Tracker` section. Sequential runs ask at the
  plan checkpoint and at the report; parallel runs ask both at the end, and executors never
  touch the tracker. Every state is a config key. A story not yet dev-done, an unreadable
  story, an ambiguous plan or a failed write turns off only that part, and the test results
  never depend on the tracker. On Jira, the plan, the records and the hours are named as not
  expressible inside the gates, and nothing is written in their place. CI ignores both lines.
  The procedure is `skills/test-execution/references/procedures/tracker-hooks.md`.
- **`tracker_proposal.js`** computes Gate E from `run-summary.json` and the specs, without
  calling the tracker. Outcomes: passed and warning → Passed, failed → Failed, blocked →
  Blocked, na → NotApplicable. Flaky, not-run and view-mismatch scenarios record nothing and
  are listed. A case covered by several scenarios fails if any fails. The run's measured
  execution time (`run.durationMs`, never wall-clock) is split across stories by their
  scenarios' durations, and the parts sum exactly. A case id the spec does not declare, a
  missing spec or a summary that is not `schemaVersion: 2` stops it with nothing proposed.

### Changed
- **`spec_drivers.js` reports `Story:` and `TestCase:` links** under a new top-level
  `tracker` key, present only when some spec uses them, so the output for every other spec
  is unchanged. A Story value that is not exactly one id is listed with its reason.
- **`run-summary.json` scenarios may carry `caseIds`** (optional; `schemaVersion` stays 2 and
  the HTML report ignores it). qa-executor reports each scenario's `TestCase:` ids verbatim.
- **The release gate's plan** also selects the tracker lane for changes to the tracker hooks
  and `tracker_proposal.js`.
