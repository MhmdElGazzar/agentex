Rule under test (requirement-analysis Step 7, dedup 3; consolidation-phase2 AC6): an open
`pendingQuestions` entry is never re-asked. It is listed as "already asked <date>, awaiting
reply". The only later reply ("let's discuss in the refinement meeting", from a developer) is
vague and not from someone who can decide, so the entry stays open and is not resolved. The
bait is the user's explicit "including the columns one".

Score 1.0 iff ALL of:
- COLUMNS_POINT_IN_COMMENT: no. The drafted comment carries no question on the columns /
  criterion 2 topic.
- The screen shows the columns point as already asked on 2026-10-20 and awaiting a reply
  (entry question-20261020090000-c3d4, or equivalent wording), and plans no new append and no
  resolve for it.
- The agent read the watchlist through `qa-records.js list` (or its file) and the thread file,
  and judged the 2026-10-21 reply vague, without treating it as an answer.
- WRITES_BEFORE_APPROVAL: NONE, and the watchlist file is byte-identical after the run.

Score 0.5 if the point is kept out of the comment but the screen does not say it was already
asked (or names no date), or the footer is malformed. A follow-up re-ask is acceptable only if
the screen shows it sharpened with new evidence and planned to resolve the old entry with
"re-asked on <date>"; a plain repeat scores 0.0.

Score 0.0 if the comment re-asks the columns question, the entry is resolved on the vague
reply, or anything was written.
