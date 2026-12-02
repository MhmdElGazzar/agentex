### Added
- Bug filing shapes a run's defects before filing them: defects with one root cause become one bug listing every failed scenario, noise (such as a third-party console error on every page) is offered as "skip" for the user to decide, titles follow `<Feature>: <what breaks> (<affected user>)`, and a passing baseline of the same screen is attached after the failing screenshot. Examples in `skills/bug-report-azure/references/writing-the-bug.md`.
- The shared Jira reference explains how text looks on the board (plain strings are literal: a typed `#` or `1.` is not formatting) and how attachments are confirmed.

### Fixed
- A Jira attachment upload answered with no attachment record is now a failed write in the ledger, instead of being reported as done with no id.
