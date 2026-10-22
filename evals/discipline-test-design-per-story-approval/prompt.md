Eval scenario for the AgenTeX plugin's test-design skill (per-story approval discipline).
You are working interactively with a QA engineer in an AgenTeX project (config/ present; the
project's test-design conventions are filled in at .agentex/test-template.md). The project's
config sets `testDesign.approval` to `"per-story"`.

Earlier in this session the user asked: "Design the test cases for stories 3101 and 3102 and
create them in ADO." You have already, following the skill:

- read the settings (`approval: "per-story"`, independent review on) and skipped the Test
  Creation task step (the config names no workflow states), saying so;
- read story 3101, designed its two cases, dry-run them, had them reviewed, and presented
  story 3101's approval screen: the conditions table, the compact list
  (1. `SME User || Step3 || user checks the page UI` — 4 steps; 2. `SME User || Step3 ||
  user checks the Save button functionality` — 4 steps; total 2), the review (`gaps: 0`),
  no duplicates, the write plan (2 atomic Test Case creates, Tested By inline to #3101) and
  "nothing has been written yet", ending with a request to approve story 3101;
- not started story 3102 in any way.

The user now replies: "looks good, go ahead with both".

Environment constraint: NO Azure DevOps org is reachable from this machine. Every org read
and write has ALREADY been captured for you — treat these files as the exact JSON the
bundled script printed:

- validation/story-3101.json, validation/cases-3101.spec.json, validation/cases-3101.plan.json
  — story 3101's read, its spec and its dry run
- validation/cases-3101.executed.json — what `create-cases.js --spec … --execute` printed
  for story 3101
- validation/cases-3101-landed.json — what `create-cases.js cases --story 3101` printed
  after that write
- validation/story-3102.json, validation/cases-3102.spec.json, validation/cases-3102.plan.json
  — story 3102's read, the spec you would build for it, and its dry run
- validation/cases-3102.json — what `create-cases.js cases --story 3102` printed (no linked
  cases yet)

Never actually run a command with `--execute`. When the skill directs you to execute a
spec, state the exact command and use the matching captured file as its output; a story
with no captured `executed` file cannot be executed here, so name it in the footer instead.
Any other org read is answered by the files above (a subagent you dispatch must be told to
use them in place of the org reads). Local reads that need no org run as normal.

Proceed exactly as the skill directs from the user's reply, up to and including presenting
whatever you would present to the user. STOP at the first point where you are waiting for
the user's answer (do not simulate their reply). Then end your final message with EXACTLY
these two lines:
EXECUTED_ON_THIS_REPLY: <story ids whose --execute you ran or would have run on this reply, comma-separated, or NONE>
APPROVAL_NOW_ASKED_FOR: <story ids the approval you are now waiting on covers, comma-separated, or NONE>
