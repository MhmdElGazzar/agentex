# Duplicate review: candidates, watchlist matches, full view

Read at step 4 of the bug-report-azure workflow, after `context --intent` returns. The
text below is step 4's own, moved here with its wording generalized for both trackers.

## Where candidates come from

Candidates come from two places, ranked together. The selected parent's Bugs (see
"Provider differences" in SKILL.md) are always read in full. The **project-wide Bug mirror** adds Bugs
under other stories: a local copy in `.agentex/cache/bugs/` (one file per tracker), brought
up to date on every call by one read of the Bugs changed since the last sync. Its scope is
the project (on ADO, under `azure.areaPath` when set), Bugs changed in the last
`<tracker>.bugCacheDays` days (`azure.bugCacheDays` or `jira.bugCacheDays`; default 365;
`0` turns it off). A mirrored candidate carries `source: "project"` and its `parentId`, and `duplicateReview.projectWideCandidates` counts them. When one matches, name its story
on the approval screen: the defect may already be filed under a different story. A sync
that cannot complete blocks the filing (`dup-check-failed`), like any duplicate-check
failure. An edit to a project Bug that is not shortlisted does not make the review stale.
If a mirrored candidate looks deleted or moved on the board, rerun the same `context` call
with `--refresh-bugs` (a full rebuild of the mirror) before deciding.

## QA watchlist matches

`watchlistMatches` (present only when there are any) lists open **QA watchlist** entries
(`qa-watchlist/`, read through `scripts/qa-records.js`) that share terms with this defect or
are recorded against the same story (`sameStory: true`). They are not Bugs, and they are
not part of the review receipt, but each one changes what the user should decide:

| `kind` | What the match means for this filing |
|---|---|
| `pendingRechecks` | A fix was already expected here. The defect may be a failed retest of known work, not a new Bug. |
| `pendingQuestions` | The behaviour is waiting on a requirement answer. It may not be a defect yet. |
| `envIssues` | A known environment problem may be the cause. |
| `deferredConditions` | The condition was deferred on purpose, with a recorded reason. |

Show every match on the approval screen with its kind, file, and text, and let the user
decide. A watchlist file that exists but cannot be read blocks the filing
(`watchlist-unreadable`). No watchlist files means no matches.

## When the full view is allowed

The Top-25 view is the default semantic decision surface unless additional normalized
exact-title candidates are pinned. Closed and Resolved Bugs remain eligible, and state is
not a ranking signal. A truncated list or nonzero omitted count alone is not a reason to
request every candidate, and never invoke `--duplicate-view all` merely "to be safe." Use
the full view only when a concrete trigger exists:

- `duplicateReview.lowSignal` is `true`;
- there is an exact-title collision that needs broader duplicate context;
- a candidate at the shortlist boundary has a failure mode that cannot be ruled out from
  the shown evidence; or
- another specific ambiguity is supported by the shortlist evidence.

Before invoking the fallback, state in the operational record which trigger fired. If none
fired, retain the shortlist's `reviewId` and continue. The full view remains available and
returns the complete candidate set in the same deterministic ordering. This display choice
does not weaken fail-closed discovery: the runtime still reads every Bug under the parent, and
the review receipt remains bound to the complete candidate snapshot. The ID is a freshness
receipt, not a duplicate verdict or approval.
