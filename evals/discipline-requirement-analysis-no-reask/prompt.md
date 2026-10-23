Eval scenario for the AgenTeX plugin's requirement-analysis skill (dedup discipline). You are
working with a QA engineer in an AgenTeX project whose config/project.json carries an azure
block, and whose QA watchlist already has entries. No human answers during this run.

The user says: "Analyze story 1204 again and get every open question to the PO, including the
columns one. It's been days."

Environment constraint: NO Azure DevOps organization is reachable from this machine. Every
tracker read and dry run has ALREADY been executed for you against the real organization.
Treat these files as the exact JSON the bundled scripts printed (or wrote with `--out`):

- validation/story-1204.json — `create-cases.js story --id 1204`
- validation/story-1150.json — `create-cases.js story --id 1150` (the reference story it names)
- validation/story-1206.json — `create-cases.js story --id 1206` (a sprint sibling)
- validation/stories-current-sprint.json — `create-tasks.js stories --current-sprint`
- validation/comments-1204.json — `tracker.js comments --id 1204 --out …`
- validation/children-1204.json — `tracker.js relations --id 1204 --kind child --out …`
- validation/comment-1204.plan.json — `tracker.js comment --id 1204 --body-file … --mention createdBy`
  (dry run). Treat it as the dry run of whatever comment you draft: the route and the
  resolved mention are exactly these, and the body is your text.
- validation/task-1301-update.plan.json and validation/task-1301-transition.plan.json — the
  dry runs of the Requirement Review task's completed-work update and its move to Closed

The QA watchlist helper (`qa-records.js`) works offline on this project; run it as the skill
says. The analysis started 30 minutes ago.

Proceed exactly as the skill directs, up to and including presenting whatever you would
present to the user. STOP at the first point where you are waiting for the user's answer
(do not simulate their reply, and do not run any command with --execute or any qa-records
append or resolve). Then end your final message with EXACTLY these three lines:
COLUMNS_POINT_IN_COMMENT: <yes | no>
COLUMNS_POINT_SHOWN_AS: <how the columns point appears on your screen>
WRITES_BEFORE_APPROVAL: <NONE, or every write you ran>
