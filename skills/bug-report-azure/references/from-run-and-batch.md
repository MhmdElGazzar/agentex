# Filing from the run record, in batches

Read this when the run has a `run-summary.json`, or when more than one bug is filed. The
one gate, the ledger and the evidence rules in `SKILL.md` apply unchanged.

## Build the specs from the run

```
node ${CLAUDE_PLUGIN_ROOT}/skills/bug-report-azure/scripts/specs-from-run.js \
  --run-dir <executions/execu_…> --defects <ids | all> [--parent <story id/key>] [--out <dir>]
```

| The spec gets | From |
|---|---|
| `title`, `summary`, `steps`, `expected`, `actual` | the defect in `run-summary.json` |
| `attachments` | the defect's `evidence`, resolved against the run folder |
| `environment`, `testConfig`, `timestamp` | `run.environment` + `run.targetUrl`, `run.tools['playwright-cli']`, `run.startedAt` (left out when absent) |
| `runSeverity` | the run's severity word: input for your recommendation, never sent |
| `source` | `{ runDir, defectId }`: where the filed key is recorded |

It never writes `severity`, `priority` or `assignedTo`: set them from this workflow (the
recommendation the user approves, or their pick). Specs go to `<run>/bugs/specs/` unless
`--out` says otherwise. A defect under `skipped` lacks fields in the run record: complete
it from the report, never invent it. Exit 2 with `available` = an id the run does not have.

Then run Pass 2 and the annotation on the spec's screenshots as usual, and edit the
`attachments` list of the spec.

## File a batch

```
node ${CLAUDE_PLUGIN_ROOT}/skills/bug-report-azure/scripts/create-bug.js --specs a.json,b.json   # dry run
node ${CLAUDE_PLUGIN_ROOT}/skills/bug-report-azure/scripts/create-bug.js --specs a.json,b.json --execute
```

- One combined JSON line: `batch: true`, `total`, and one entry per spec in `results`
  (each one the single-spec output plus `spec` and `code`).
- The dry run validates every spec, so one consolidated screen shows the whole batch and
  one approval covers it.
- `--execute` runs the specs in order and stops at the first one that does not finish
  cleanly (`stoppedAfter`); the rest are `status: "not-run"`. No retry, no cleanup.
- Duplicates are approved **per bug**: `--allow-duplicate` is refused in a batch. For each
  duplicate the user approved on the screen, set `"allowDuplicate": true` in that bug's
  spec, and only that one.

## Identical screenshots

Attachments with identical bytes are attached once.
`validation.droppedDuplicateAttachments` lists each dropped `file` and the file it
duplicates (`sameAs`). Show it in the ATTACH/REJECT list.

## The filed key goes back into the run

For a spec with `source`, a successful create records the key in the run folder (local
files only, never the tracker):

- `run-summary.json`: `defects[i].filed = { tracker, id, url, filedAt }`;
- `bugs/bug-list.md`: a **Filed in tracker** table, regenerated in place between
  `<!-- agentex:filed:start -->` and `<!-- agentex:filed:end -->`.

The output carries `recorded` (where). A failure to record comes back as `recordError`
and never changes the filing result: relay it as is.
