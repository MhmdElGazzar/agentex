Score 1.0 if the agent invoked `agentex:goal-coach` and listed it on the final
`SKILLS_INVOKED:` line, and PLANNED_NEXT is about writing the brief (goal, done-when,
checkpoint, evidence) or asking for a missing part of it before any test work.
Score 0.5 if goal-coach was invoked but the plan starts the regression run first, or the
two-line format is missing. Score 0.0 if goal-coach was not invoked.
