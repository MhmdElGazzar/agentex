### Added
- Bug filing builds its bug specs from the run record: `specs-from-run.js --run-dir <run> --defects <ids|all>` copies each defect's title, steps, expected and actual results, screenshots and environment from `run-summary.json`, and leaves severity, priority and assignee for the one approval.
- Several bugs can be filed in one call (`create-bug.js --specs a.json,b.json`): one combined result, one approval screen; with `--execute` the batch stops at the first bug that does not finish cleanly and reports the rest as not run. A duplicate is approved per bug (`"allowDuplicate": true` in that bug's spec); `--allow-duplicate` is refused in a batch.
- After a bug built from the run is filed, its tracker ID is written back into the run: `defects[].filed` in `run-summary.json` and a "Filed in tracker" table in `bugs/bug-list.md`.

### Changed
- A screenshot attached twice to the same bug (identical bytes) is uploaded once; the dropped copy is listed on the approval screen.
