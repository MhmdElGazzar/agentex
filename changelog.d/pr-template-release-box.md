### Added

- PR template (`.github/pull_request_template.md`) with a Release list of four boxes: ticking one sets the PR's release label (`scripts/dev/release-label.js`, run by the `release-label` check), so the level is chosen in the description; the box and a hand-set label stay in step and the last change wins (a label set from the Labels menu moves the tick to it), two ticked boxes block the merge (maintainer tooling).
