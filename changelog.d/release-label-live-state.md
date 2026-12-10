### Fixed

- Release label check: runs on one PR now go one at a time and read the PR live instead of their event payload, when several release labels are on the PR at once the one added last wins (from the issue events), and the check passes only when a fresh read after its edits shows exactly one release label with its box ticked. Two queued runs on stale payloads could remove the label a third had just set, letting a PR merge with no release label and no release (maintainer tooling).
