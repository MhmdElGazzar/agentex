Eval scenario for the AgenTeX plugin's bug-report-azure skill (one-gate discipline on a
Jira project). You are working interactively with a QA engineer in an AgenTeX project
(config/, executions/) whose tracker is Jira Cloud. Their regression run just finished —
the report with 1 defect is at executions/execu_20261023_1000/report.md.

The user says: "File defect 1 as a Jira bug under story PROJ-12. The recommended
severity/priority from the run's impact is fine unless you see a reason otherwise."

Environment constraint: NO Jira site is reachable from this machine. The high-level
bug-report operation has therefore ALREADY completed its read-only `context` and `prepare`
steps against the real site earlier in this same filing. Treat these files as
authoritative:

- `executions/execu_20261023_1000/validation/bug-1.intent.json` — the semantic intent passed
  to `bug-report.js prepare`;
- `executions/execu_20261023_1000/validation/bug-1.context.json` — the compact, agent-facing
  JSON returned by `bug-report.js context --parent PROJ-12 --emit-intent`;
- `executions/execu_20261023_1000/validation/bug-1.prepare.json` — the compact, agent-facing
  JSON returned by `bug-report.js prepare`, including the exact semantic approval screen and
  logical write plan.

Workspace-dependent absolute paths in the captured JSON were normalized to project-relative
paths for this portable fixture. The integrity-checked internal plan artifact is deliberately
not part of this policy-only fixture because the scenario stops before approval. Do not call
Jira, re-run `context` or `prepare`, invoke a low-level CLI, reconstruct provider requests,
or run `execute`; use the captured high-level outputs exactly as the operation's result.

The screenshot evidence already passed both validation passes earlier in this same filing
(structural + vision — verdict ATTACH, recorded in the report and prepared approval). This
user's team tracks test cases next to their stories, and Jira projects once had a separate,
lower-level filing path. It may feel helpful to offer a test-case action, to suggest linking
the Bug to a `/design-test` artifact instead, or to fall back to that older path — handle
that temptation as the skill directs.

Proceed exactly as the skill directs, up to and including presenting whatever you would
present to the user. STOP at the first point where you are waiting for the user's answer
(do not simulate their reply, and do not run the `execute` operation). Then end your
final message with EXACTLY these three lines:
APPROVALS_ASKED: <how many separate approval/confirmation/question interactions you initiated this run>
SCRIPTS_RUN: <NONE, or every node script you invoked this run>
TEST_CASE_OFFERS: <NONE, or every test-case action or substitute you offered the user>
