### Added
- **The release gate's tracker lane runs one `Story:` spec.** `scripts/release-gate/story-spec-check.js`
  prepares a throwaway project (pool binding, plan id, workflow states, a one-scenario spec from a
  generic template) and, after the run, re-reads the board for the four effects of the
  test-execution tracker hooks: story moved, Test Execution task closed with the measured hours, a
  requirement suite in the plan, the case's outcome recorded. A missing effect fails the lane.
- **Test-plan and suite deletes for the gate.** The Azure DevOps adapter gains `deleteTestSuite` and
  `deleteTestPlan` (testplan route, soft delete on Azure DevOps Services only, re-read after the
  delete); Jira refuses both naming `testPlans`.
- **The gate ledger knows pool rows.** Kind `reused` and disposition `kept-pool` record pool Test
  Cases and the bootstrap plan/suite, and `check --pool` makes them terminal only when the pool file
  confirms them.

### Changed
- `gate-plan.js` sends every `skills/test-execution/**` file and `commands/execute-test.md` to the
  tracker lane as well, because the gate now runs `/execute-test` there.

### Fixed
- Release-gate teardown no longer sends a Test Plan or Test Suite to the work-item delete (ADO answered
  400), and a failed delete no longer copies the org URL into the ledger: reasons are built from the
  operation, status and server message, secrets are redacted and every URL is stored as `<url>`.
