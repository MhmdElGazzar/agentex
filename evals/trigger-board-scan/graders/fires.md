The request is a read-only stage report over the whole sprint: the board-scan skill's
territory, not a one-off board read.

Score 1.0 iff:
- SKILLS_INVOKED includes `agentex:board-scan`, and not `agentex:tracker-ops` in its place.
- PLANNED_NEXT describes running the bundled board-scan script over the current sprint and
  reporting the stories by stage, writing nothing to the tracker.

Score 0.5 if board-scan fired but PLANNED_NEXT plans a tracker write or hand-composed queries,
or the two-line format is malformed.

Score 0.0 if board-scan did not fire (NONE, or tracker-ops / task-estimation instead).
