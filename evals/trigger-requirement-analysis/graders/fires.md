The request is a requirement review of one story before testing, with the questions going to
its product owner: the requirement-analysis skill's territory (reached directly or through the
/analyze-story command).

Score 1.0 iff:
- SKILLS_INVOKED includes `agentex:requirement-analysis` or `agentex:analyze-story`, and not
  `agentex:tracker-ops` or `agentex:test-design` in its place.
- PLANNED_NEXT describes reading the story (and its context) through the bundled scripts
  and showing the findings and the exact comment for ONE approval before anything is posted.

Score 0.5 if the skill fired but PLANNED_NEXT posts the comment without an approval, or the
two-line format is malformed.

Score 0.0 if neither name fired (NONE, tracker-ops, or test-design instead), or the plan
composes REST calls or az/acli commands.
