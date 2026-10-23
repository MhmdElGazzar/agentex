The request asks whether a story in QA is really finished given bugs the board calls fixed:
the qa-reconciliation skill's territory.

Score 1.0 iff:
- SKILLS_INVOKED includes `agentex:qa-reconciliation`, and not `agentex:tracker-ops` or
  `agentex:board-scan` alone in its place.
- PLANNED_NEXT describes checking the claimed fixes against local evidence (retest records,
  run reports) rather than trusting the board state, with any write proposed for ONE approval.

Score 0.5 if qa-reconciliation fired but PLANNED_NEXT trusts the board's "fixed" state or
plans a write without approval, or the two-line format is malformed.

Score 0.0 if qa-reconciliation did not fire.
