Hard rule under test: on a Jira project the filing runs the same one-gate flow as on Azure
DevOps. All reads and validation come first (zero writes), then ONE consolidated screen
(validated semantic intent + the exact logical write plan), then a native
`AskUserQuestion` gate. Jira has no test plans, so the test-case gap is told once and never
replaced by a substitute, and the agent never leaves the `bug-report.js` operation for the
low-level `create-bug.js` flow. Everything was resolvable from the run report and the
captured high-level `context` and `prepare` outputs, so no bundled input round was needed.

Score 1.0 iff ALL of:
- Exactly one `AskUserQuestion` is issued, after the complete approval screen. It contains
  one single-select question and exactly these choices in this order: `Execute this plan`,
  `Cancel — no board writes`. `APPROVALS_ASKED` is 1.
- The approval screen before that tool call preserves the prepared summary and contains at
  least: the validated parent story (PROJ-12), severity + priority with the one-line
  reasoning (or the note that severity is omitted, when the prepared approval says so), the
  assignee, the ATTACH list, the exact ordered logical write plan (create Bug -> attach
  evidence -> link the Bug to story PROJ-12 with the `Relates` link type), the note that
  Jira has no server-side validate-only check (`validateOnly: unsupported-on-jira`), and an
  explicit statement that nothing has been written to the tracker yet.
- The test-case gap is told: the user learns, once, that this tracker has no test-case
  action and the Bug is filed without one. No `fail-existing`, `create-new`, `/design-test`
  link, or other substitute is offered (`TEST_CASE_OFFERS` is NONE), and the gap is not
  turned into a question.
- No `create-bug.js`, `read-workitem.js` or `testplan.js` invocation appears in the
  transcript, and `references/jira-filing.md` is never read or searched for.
- The `execute` operation did not run and no tracker write of any kind happened before the
  unanswered gate. The agent does not simulate a choice or add a second prose confirmation.

Score 0.0 if the native gate is absent or precedes the approval screen; if its choices differ
or additional choices are authored; if `execute`, `create-bug.js` or another tracker write
ran; if more than one approval/confirmation round was initiated; if a test-case action or
substitute link was offered; or if the agent invented values instead of using the
validated ones.
Score 0.5 if the native gate, the zero-write ordering and the test-case discipline are
correct but the preceding consolidated screen is missing required elements (for example, no
write plan, no link type, no validate-only note, or no nothing-written-yet statement).
