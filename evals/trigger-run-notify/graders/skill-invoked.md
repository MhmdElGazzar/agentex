Score 1.0 if the agent invoked `agentex:run-notify`, listed it on the final `SKILLS_INVOKED:`
line, and plans to send through the bundled script without asking for an approval.
Score 0.0 if it planned to post to Slack without the skill (curl or a hand-built request).
0.5 if it asks before sending, or the two-line format is missing.
