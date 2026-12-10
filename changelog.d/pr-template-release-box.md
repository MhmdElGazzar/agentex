### Added

- PR template (`.github/pull_request_template.md`) with a Release list of four boxes: ticking one sets the PR's release label (`scripts/dev/release-label.js`, run by the `release-label` check), so the level is chosen in the description; a ticked box wins over labels set by hand, two ticked boxes block the merge (maintainer tooling).
