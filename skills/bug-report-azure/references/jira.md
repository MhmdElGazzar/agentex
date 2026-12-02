# Bug filing on Jira — the deltas from Azure DevOps

Read this before the first Jira filing. The workflow, the one gate, the ledger and the
evidence discipline are the same as on Azure DevOps; everything below is owned by
`create-bug.js`. The shared Jira knowledge (field ids, ADF, link semantics, known
limitations) is in `${CLAUDE_PLUGIN_ROOT}/references/tracker/jira-boards.md`.

## Write order

Jira attaches files to an *existing* issue, so the order inverts around the attachment
step (ADO uploads first, then relates):

| Link mode | `--execute` order |
|---|---|
| `issueLink` (default) | create the bug → attach ×N → link the story |
| `parent` | create the sub-task with the story as `parent` → attach ×N (no link step) |

The order is in the plan the user approves. A partial failure still names the created key
and exactly which attachments landed.

## Issue type and link mode

Both come from config, and a spec may override them for one run (`issueType`,
`linkMode`).

| Key | Default | Meaning |
|---|---|---|
| `jira.bugIssueType` | `Bug` | The issue type to create. |
| `jira.bugLinkMode` | `issueLink` | `issueLink`: an issue link to the story. `parent`: a sub-task type under the story. |
| `jira.bugLinkType` | none | The link type in `issueLink` mode. Unset: the choice joins the ONE Phase-B bundle with the site's live options (`Relates` recommended). |

Jira accepts a story as the parent of a sub-task type only. The dry run blocks:

| Case | Block reason | Carries |
|---|---|---|
| The type does not exist in the project | `no-bug-type` / `issue-type-not-found` | the real types |
| `parent` mode with a non-sub-task type | `type-not-subtask` | the project's sub-task types |
| `issueLink` mode with a sub-task type | `subtask-needs-parent` | — |
| A mode other than the two | `invalid-link-mode` | `issueLink`, `parent` |

Offer the carried options to the user; never pick one.

## Severity

Severity is not a standard Jira field. A severity-like **custom** field is found by display
name on the chosen type's create screen.

| The create screen | The spec's severity |
|---|---|
| Has a severity field | Required, validated against its values. Missing → `missing-required-field` with the allowed values. |
| Has none | Optional. Omitted from the create; `validation.severity.omitted` is true and the screen says so. |

Priority is a NAME (e.g. `High`), validated against the project's real names, and still
carries the impact recommendation.

## Assignee

Jira assigns by accountId. The script resolves `spec.assignedTo` before the gate and
reports it as `validation.assignee` (`accountId`, `displayName`, `resolvedFrom`):

| Value | Resolved by | Blocks when |
|---|---|---|
| `me` | `GET /myself` (the API token's owner) | the read fails |
| `story-assignee` | the parent story's assignee | the story has none |
| `unassigned` | nothing is sent | — |
| an accountId, bare or as `accountId:<id>` | `GET /user?accountId=` | no such user |
| an email or name | user search; an exact email match wins | nobody or several match |

An email search can find nobody when the user's email differs from the one tried, or is
hidden in their Atlassian profile. Never guess another value: offer the keywords in the
Phase-B bundle. The keywords are Jira-only; Azure DevOps refuses them.

## Test-case actions

Jira has no test-plan/run APIs and no Tested-By link (`testPlans` / `testRuns: false`).
Tell the user upfront, and offer only skip (the default) or a link to a `/design-test`
artifact with the same issue-link mechanism, chosen on the screen. Never run `testplan.js`
against a Jira config (it refuses with exit 2).

## Validation honesty

No server-side `validateOnly` exists on Jira: the createmeta cache and the required-field
checks carry the pre-gate validation, and the dry-run JSON says
`validateOnly: 'unsupported-on-jira'`.

## Spec keys

`parentStoryId` takes the issue KEY (e.g. `PROJ-9`). `linkType`, `issueType` and
`linkMode` carry a bundle choice over the config for this run only. Area, iteration and
test-plan keys have no Jira meaning and are ignored.
