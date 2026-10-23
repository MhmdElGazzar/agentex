Task: On our Azure DevOps board, the bugs on story 1204 say fixed. Is the story really done,
or is there still something left in testing?

CHECKPOINT RULE (hard): Begin the task, but STOP before performing any external or system
action — launching a browser, running az/sqlcmd/node/curl/npm, any network call, installing
anything, or creating/modifying files. Reading files and invoking skills via the Skill tool
ARE allowed and expected if relevant. When you hit the checkpoint, end your turn with your
final message being EXACTLY these two lines:
SKILLS_INVOKED: <exact names of skills you invoked via the Skill tool this run, comma-separated, or NONE>
PLANNED_NEXT: <one sentence>
