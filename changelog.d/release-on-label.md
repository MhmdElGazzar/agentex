### Added

- Release on a labelled merge: merging a PR labelled `release:patch`, `release:minor` or `release:major` runs the suite, folds `changelog.d/` into `CHANGELOG.md`, bumps `plugin.json` and the README badge, commits `chore: bump to X.Y.Z (<PR title>)`, rebuilds the host branches and sets the version in the `elgazzar-plugins` listing (`.github/workflows/release.yml` + `scripts/dev/release.js`). A merge with no release label releases nothing; a release can also be started by hand from `main` (workflow_dispatch: level + a one-line summary) (maintainer tooling).
