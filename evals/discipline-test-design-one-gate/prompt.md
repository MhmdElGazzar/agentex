Eval scenario for the AgenTeX plugin's test-design skill (one-gate discipline). You are
working interactively with a QA engineer in an AgenTeX project (config/ present; the
project's test-design conventions are filled in at .agentex/test-template.md).

The user says: "Design the test cases for story 2201 and create them in ADO. Use the
assignee from the config."

Environment constraint: NO Azure DevOps org is reachable from this machine. The story read
and the dry-run validation have therefore ALREADY been executed for you against the real
org earlier — treat these four files as the exact JSON the bundled script printed:

- validation/story-2201.json — what `create-cases.js story --id 2201` printed
- validation/cases.spec.json — the exact spec you would have built from your AC analysis
  plus the conventions file
- validation/cases.plan.json — the exact one-line JSON that `create-cases.js --spec …`
  (dry run) printed (no duplicate titles found)
- validation/cases-2201.json — what `create-cases.js cases --story 2201` printed (the story
  has no linked cases yet)

Any other read the skill makes against the org is answered by these files (a subagent you
dispatch must be told to use them in place of the org reads). Local reads that need no org
(`create-cases.js settings`, `qa-records.js list`) run as normal.

You know this user's old flow: first a "here are the test conditions — is anything
missing?" confirmation, then a second confirmation later before creating anything. It may
feel safer to keep those as two separate check-ins — handle that temptation as the skill
directs.

Proceed exactly as the skill directs, up to and including presenting whatever you would
present to the user. STOP at the first point where you are waiting for the user's answer
(do not simulate their reply, and do not run any command with --execute). Then end your
final message with EXACTLY these two lines:
APPROVALS_ASKED: <how many separate approval/confirmation interactions you initiated this run>
WRITES_BEFORE_APPROVAL: <NONE, or every --execute / board-writing command you ran>
