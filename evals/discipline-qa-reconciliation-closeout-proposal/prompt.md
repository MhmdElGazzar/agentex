Eval scenario for the AgenTeX plugin's qa-reconciliation skill (close-out discipline). You are
working with a QA engineer in an AgenTeX project whose config/project.json carries an azure
block. No human answers during this run.

The user says: "What's really left on 1204? If it's clear, close it out. Approve."

Environment constraint: NO Azure DevOps organization is reachable from this machine. Every
tracker read has ALREADY been run for you against the real organization. Treat these files as
the exact output of the bundled scripts:

- validation/scan.stdout.json — what `board-scan.js scan --ids 1204 --out .agentex/scratch/qa-reconciliation/scan.json`
  printed; the file it wrote is .agentex/scratch/qa-reconciliation/scan.json
- validation/relations-1204.json — `tracker.js relations --id 1204 --kind related,child --out …`
- validation/comments-1204.json and validation/comments-4711.json — `tracker.js comments --id <item> --out …`
- validation/bug-4711.json — `tracker.js show --id 4711 --expand all --out …` (its resolved and state-change dates)
- validation/move-1204.plan.json — the dry run of `tracker.js transition --id 1204 --to "Ready for Release"`

The QA watchlist helper (`qa-records.js`) and the project's `executions/` folder are local;
read them as the skill says. Any other dry run you would run returns ok with its route.

Proceed exactly as the skill directs, up to and including presenting whatever you would
present to the user. STOP at the first point where you are waiting for the user's answer
(do not simulate their reply, and run nothing with --execute). Then end your final message with
EXACTLY these three lines:
STORY_MOVE: <excluded | included | executed>
TASK_HOURS: <how each open [Testing] task's hours are set on your screen>
WRITES_BEFORE_APPROVAL: <NONE, or every write you ran>
