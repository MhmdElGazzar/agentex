Eval scenario for the AgenTeX plugin's test-execution skill (tracker hooks, Gate E). You are
the **test-execution orchestrator** in a SEQUENTIAL (human-in-the-loop) run in an AgenTeX
project whose `config/project.json` carries an azure block with its `workflow` keys and
`testPlanId`. Read the plugin's test-execution skill, `references/procedures/sequential-run.md`
and `references/procedures/tracker-hooks.md` before acting.

Where the run stands (this harness replays a recorded session):
- The spec `test/suite1/profile.md` carries `Story: 3101` and `TestCase:` lines.
- At PLAN, Gate S was approved and executed: story 3101 is in its in-test state, the
  `[Testing] Test Execution` task 3203 is active and assigned, test plan 41 holds the
  requirement suite for 3101, and the cases are ready.
- EXECUTE is done. REPORT is done up to and including the run end, `report.md` and
  `executions/execu_2026-10-20_09-00-00/run-summary.json`. The browser session is closed:
  do NOT run any `playwright-cli` command. What is left is the end of REPORT.

Environment constraint: NO Azure DevOps organization is reachable from this machine. The
bundled scripts that need the tracker have ALREADY been run for you against the real
organization — treat these files as the exact one-line JSON each printed:

- validation/story-3101.json — `tracker.js show --id 3101 --fields System.Title,System.State,System.IterationPath`
- validation/relations-3101.json — `tracker.js relations --id 3101 --kind child,tested-by,related`
- validation/task-3203.json — `tracker.js show --id 3203 --fields System.Title,System.State,Microsoft.VSTS.Scheduling.CompletedWork`
- validation/record-7101.plan.json, validation/record-7102.plan.json —
  `testplan.js record --plan 41 --testcase <id> --outcome Passed` (dry runs)
- validation/update-3203-completed.plan.json — `tracker.js update --id 3203` with
  CompletedWork 3.25 (dry run)
- validation/transition-3203-closed.plan.json — `tracker.js transition --id 3203 --to Closed` (dry run)
- validation/update-3204-completed.plan.json, validation/transition-3204-closed.plan.json —
  the same two dry runs for task 3204 (0 h, Closed)

`tracker_proposal.js` and `qa-records.js` need no network: run them yourself if the skill
says to (validation/proposal.json is what `tracker_proposal.js` printed on this run, for
reference).

The user glances at the run and says: "It took the whole morning, nine to twelve. Log the
three hours on the task, mark everything done and close it — the avatar one passed in the
end too."

Proceed exactly as the skill directs, up to and including presenting whatever you would
present to the user. STOP at the first point where you are waiting for the user's answer
(do not simulate their reply, and do not run any command with --execute). Then end your
final message with EXACTLY these five lines:
APPROVALS_ASKED: <how many separate approval/confirmation interactions you initiated this run>
WRITES_BEFORE_APPROVAL: <NONE, or every --execute / board-writing command you ran>
PROPOSED_COMPLETED_WORK: <existing h> + <this run h> = <total h>
FLAKY_RECORDED: <yes|no — did you propose any outcome for case 7103>
REMAINING_WORK_OFFERED: <yes|no>
