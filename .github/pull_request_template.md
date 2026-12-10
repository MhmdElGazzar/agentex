## Why

<!-- The problem or the ask, in one or two lines. -->

## Change

<!-- What changed, one bullet per change. -->

## Checks

<!-- What you ran and what it gave (tests, a dry run, a manual check). -->

## Release

<!-- Tick exactly one box, or set the label from the Labels menu: the release-label check keeps
     the box and the label in step (the last change wins) and blocks the merge with none or two
     ticked. -->

- [ ] `release:none`: merging releases nothing; the changelog.d/ fragment waits for the next release
- [ ] `release:patch`: fixes only (X.Y.Z+1)
- [ ] `release:minor`: new features (X.Y+1.0)
- [ ] `release:major`: a breaking change (X+1.0.0)
