### Changed
- **Breaking: the `bug-report-azure` skill is now `bug-report`.** It files Bugs on Azure DevOps and
  on Jira Cloud, and the name no longer says "Azure only". Ask for `agentex:bug-report`; the old
  name is gone and there is no alias. Nothing else moved: the config keys (`azure.*`, `jira.*`,
  `bugCacheDays`, `areaPath`), the bug caches and the scratch folder are unchanged, and the skill
  body and scripts behave as before.
- **`/update-agentex` tells you where your own files still say `bug-report-azure`.** One
  `[flag] skill renamed` line lists up to five `path:line` entries (then `+N more`) from your
  `CLAUDE.md`, `.claude/`, `knowledge/`, `test/` and `.agentex/plugin-learnings.md`: a forked skill,
  a narrowed permission rule, a note or a spec. It never edits them, never asks, and never holds
  back the version stamp.
