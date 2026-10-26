# The field-feedback loop and the maintainer harvest

AgenTeX learns from the projects that use it, without any project sending anything. This
page covers the loop end to end and the maintainer's harvest script.
The user-facing side is [field-feedback.md](../field-feedback.md).

## The loop

1. **Capture.** When an agent works around a gap in AgenTeX (a plugin skill, command or
   script failed or could not do the job, the user corrected the same thing twice, the agent
   wrote a helper script for something AgenTeX should do, or an AgenTeX skill was copied into
   `.claude/skills/`), the `field-feedback` skill appends one entry to
   `.agentex/plugin-learnings.md` through `scripts/field_feedback.js capture`, says so in
   one line and carries on. It never asks. Secret values never reach the file: `.env` values
   and credential shapes are replaced before the write.
2. **Absorb on update.** After `/update-agentex` has migrated the project, one message lists
   the entries the new version may cover and the forked plugin skills, with the CHANGELOG
   lines that back each item. One yes marks the entries absorbed (exactly the entry line
   changes) and moves the listed forks into `.agentex/scratch/field-feedback/retired-skills/`.
   A no changes nothing and is asked again next time. A plan with items to review by hand only
   is told, not asked. `CLAUDE.md` is never edited.
3. **Harvest.** The maintainer reads every consumer project they can reach, read-only, with
   `scripts/harvest/harvest.js`, and triages the report.

## What leaves a machine, and what does not

- **Nothing leaves a machine.** No script of this loop reaches the network, and no command
  or skill sends anything.
- **The entries are the user's.** They may edit or delete any entry. Only the plugin appends
  or marks one.
- **Commit the learnings file before a migration.** `.agentex/` is migration-owned, so an
  uncommitted `plugin-learnings.md` stops a real migration. The absorption step also refuses
  to touch an uncommitted learnings file or a forked skill with uncommitted edits, and says
  which paths to commit.

## Running the harvest

```
node scripts/harvest/harvest.js --root <project> [--root <project>…] [--roots-file <file>] [--out <dir>] [--sessions-dir <dir>…] [--no-sessions]
```

Roots also come from `AGENTEX_HARVEST_ROOTS`; there is no default. The script lives under
`scripts/harvest/` and no host ships it. See [its README](../../scripts/harvest/README.md) for the
signals it reads and the exit codes.

It also reads the host's session transcripts of each project and reports the agent's execution friction there as categories and counts (`--no-sessions` skips them). It only reads. It never opens `.env` files or `test/.auth/`, starts no process and touches no
network. It writes two files, `report.md` and `report.json`, and refuses a destination inside
the plugin repo, the planning repo or any root.

**The report contains consumer specifics. It stays out of the plugin repo and the planning repo.**
Open the report, group what repeats, and write each finding up in general terms: the gap, the
skill it touches and the evidence count, never a project's names, URLs or data. A learning
the harvest lists as absorbed needs no action.

## For contributors

- `scripts/lib/learnings.js` owns the entry grammar (`schemaVersion` 1) and the append lock;
  `plugin_inventory.js` lists skills and commands and detects forks;
  `feedback_sanitize.js` replaces secret values before a capture writes.
- The harvest reuses the learnings parser and the fork detection, so the grammar has one home.
- A new test seam environment variable goes into `INTERNAL_ENV` in `scripts/lint_plugin.js`
  with its reason. `AGENTEX_HARVEST_ROOTS` is there as maintainer-only and never appears in
  a consumer `.env.example`.
