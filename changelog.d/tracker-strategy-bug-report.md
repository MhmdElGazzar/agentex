### Added
- **Jira bug filing runs through the same flow as Azure DevOps.** `bug-report.js`
  (`context` → `prepare` → `execute`) now serves a Jira project: a ranked duplicate review
  (Bugs linked to the story in either direction, its Bug sub-tasks, and Bugs under other
  stories from a project-wide mirror at `.agentex/cache/bugs/tracker-bugs-jira.json`),
  one approval screen and an exact ledger (create Bug, attach screenshots, link story).
  The mirror covers Bugs updated in the last `jira.bugCacheDays` days (default 365, `0`
  turns it off) and blocks, rather than guess, when a project is too large for the
  window. The Jira adapter gains `whoami()`: a search made with a rejected token is
  answered anonymously with no results, so the filing checks the identity first and
  blocks on a rejected one. Filing without a test case is the only option on Jira, said
  once; asking for `fail-existing` / `create-new` is refused before any request.
- **Bug filing is built on a provider strategy registry.** A new tracker adds an adapter,
  a bug-filing strategy and one registry line; the filing spine holds no tracker-specific
  code. A shared conformance suite runs every strategy, and a synthetic third, through
  the spine, and 38 recorded Azure DevOps cases pin its output byte for byte.

### Changed
- **The Jira hand-off to `references/jira-filing.md` is gone.** It supersedes the
  `bug-report-rebuild` entry that said Jira keeps its create-bug hand-off: bug filing on Jira
  now uses the one flow, and `create-bug.js` stays as the internal mechanics behind it.
  The `/design-test` artifact link that doc offered is no longer offered.
- **`references/tracker/capabilities.md` lists the bug-filing test-case action**
  (`testPlans`, `testRuns`: supported on Azure DevOps, refused on Jira).
