### Added
- **An independent gap review before test cases are approved.** `/design-test` now dispatches
  a fresh, read-only reviewer once the dry run passes. It reads the story and the planned
  cases from the scratch spec, and reports **Dropped** acceptance criteria (no case covers
  them), **Unanchored** cases (no AC behind them, including a text case with no new or
  changed string) and **Placeholder integrity** (every `TBD — pending question <id>` points
  at a question that is still open for the story). The report sits on the one approval
  screen, so a gap is fixed in the spec before any Test Case exists on the board. It is on
  by default (`testDesign.independentCoverageCheck`); set it to `false` to keep the ledger
  table alone. With no subagent available the run says so and labels the table a self-check.
- **A per-story approval mode.** `testDesign.approval: "per-story"` asks one approval for each
  story, and a general "go ahead" never approves the next story. The default stays
  `consolidated`: one approval for every story, with the display split into per-story blocks
  above 15 cases or 3 stories.
- **The Test Creation task follows the work.** Step 0 activates each story's
  `[Testing] Test Creation` task (one approval for all of them) and the last step proposes the
  elapsed hours, confirms them per task, and closes it, following the task lifecycle
  reference. An unset state, a missing task or a disabled task is said and skipped.
- **Two free reads in `create-cases.js`.** `cases --story <id> [--out <file>]` lists the
  cases already linked to a story (ADO Tested By; Jira links of any type and sub-tasks) with
  their steps parsed back, and `settings` prints the `testDesign` block with its defaults. A
  malformed config value exits 2 naming the key. `--out` writes UTF-8 and prints counts only,
  so non-ASCII text never travels through a pipe.
- **A third tracker is a strategy and one registry line.** `create-cases.js` no longer
  branches on the provider: ADO and Jira run one validate, plan and ledger spine through
  `skills/test-design/scripts/strategies/`, behind the same fail-closed registry as the other
  skills. A provider with no strategy, or an incomplete one, exits 2 before any request. A
  conformance suite, including a synthetic third provider, pins the contract, and a golden
  suite pins today's output for both trackers byte for byte. Maintainer tooling; nothing
  changes for a project.

### Changed
- **The approval screen is compact.** It shows the conditions table with its covers column, a
  numbered list of titles with step counts and TBD flags, the reviewer's report, duplicate
  results, the write plan and "nothing has been written yet". Full steps appear when asked for,
  as a re-render, not a gate.
- **`testDesign.independentCoverageCheck` now defaults to `true`** in the config defaults, the
  scaffolded `config/project.json` and `docs/configuration.md`. A project that sets it keeps
  its value; a scaffold written earlier is not rewritten.
- **Sharper case-design rules.** A text case only when the AC adds or changes a string. A
  variant of a reference story mirrors the reference story's full case set. A qualifier sits
  inside the condition segment of the title, never as a fourth `||` segment. A `TBD` step is
  allowed only for an open question id; otherwise the point joins the one bundled question.
  Story and case reads use the script's JSON, or `--out` and Read, and are never piped.
