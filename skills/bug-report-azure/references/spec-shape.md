# The bug spec (input of create-bug.js)

Read this before writing or editing a spec by hand. `specs-from-run.js` writes the run's
part of it for you (see `from-run-and-batch.md`).

## Azure DevOps

```json
{
  "title": "Concise defect statement",
  "severity": "2 - High",
  "priority": 1,
  "parentStoryId": 0,
  "assignedTo": "{{ASSIGNEE_EMAIL}}",
  "summary": "One-line summary shown in the Repro header",
  "steps": ["Step 1", "Step 2", "Step 3"],
  "expected": "What should happen",
  "actual": "What actually happened",
  "environment": "{{ENVIRONMENT}}",
  "bugCategory": "{{BUG_CATEGORY}}",
  "areaPath": "{{AREA_PATH}}",
  "iterationPath": "{{ITERATION_PATH}}",
  "testConfig": "Windows 11 / Chrome",
  "timestamp": "1/1/2026 3:00 PM",
  "attachments": ["executions/.../screenshots/ERROR.png"]
}
```

## Jira

The same keys, except: `parentStoryId` is the issue KEY (`PROJ-9`); `priority` is a NAME
(`High`); `severity` is needed only when the create screen has a severity field; and the
area, iteration and test-plan keys are ignored. Jira-only keys: `issueType`, `linkMode`,
`linkType` (one-run overrides of the config) and the assignee keywords. Details in
`jira.md`.

## Keys from the run and the batch

`runSeverity` (input for the recommendation, never sent), `source` (where the filed key is
recorded) and `allowDuplicate` (a per-bug duplicate approval in a batch). Details in
`from-run-and-batch.md`.

## Rules

- `severity` / `priority` come from the gate (recommendation approved or user's pick) and
  are validated against the **project's** picklists — the script never invents them.
- `areaPath` / `iterationPath` default to the parent story's when omitted.

## Flags

| Flag | Use |
|---|---|
| `--spec <file>` / `--specs <a,b>` | One bug / a batch |
| `--execute` | Write, after the one approval |
| `--allow-duplicate` | One bug, after the user's explicit go-ahead; refused in a batch |
| `--no-screenshots` | A deliberate, user-confirmed evidence waiver |
| `--force` | Override the attachment structural check |
| `--refresh-fields` | Rebuild the field cache |
