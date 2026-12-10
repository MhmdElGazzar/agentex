# Contributing a Pull Request

## Before you start

Read [Conventions](./conventions.md) — the no-employer-data rule especially; it's the most
common reason a PR needs a revision.

## Workflow

1. **Fork** `MhmdElGazzar/agentex` and branch off `main`.
2. **Build your change** following the patterns in [Architecture](./architecture.md) and the
   worked example in [Adding a Skill](./adding-a-skill.md).
3. **Run script tests** for anything you touched or added — see [Testing](./testing.md).
4. **Update docs** — a new skill needs a row in `docs/README.md`'s table (and the root
   `README.md` feature table if it's user-facing).
5. **Add a changelog fragment** `changelog.d/<slug>.md` instead of editing `CHANGELOG.md`
   (every branch editing that file conflicts on every merge). A fragment holds only
   `### Added` / `### Changed` / `### Fixed` sections, each followed by `- ` bullets — see the
   example in [Adding a Skill](./adding-a-skill.md#8-wire-it-up) for the wording. Check it with
   `node scripts/dev/changelog.js --check`; the maintainer folds the fragments into
   `CHANGELOG.md` at release with `node scripts/dev/changelog.js --assemble <X.Y.Z>`.
6. **Open the PR** against `main`, describing what changed and why.

## What gets checked on review

- No employer/project-specific data leaked in anywhere (see
  [Conventions](./conventions.md#never-ship-employerproject-specific-data))
- Secrets stay env-only, never hardcoded or logged
- New scripts have a passing `.test.js` covering success/`FAIL`/`BLOCKED`
- `SKILL.md` stays judgment-only; mechanics belong in `references/`
- Naming follows the noun-skill / verb-command convention
- Docs are updated and the change has a `changelog.d/` fragment

## After merge

A merge does not release by itself. The maintainer releases by putting one label on the PR
before merging it: `release:patch`, `release:minor` or `release:major`. The label also says the
release gate ran. When a labelled PR is merged, `.github/workflows/release.yml`:

1. runs the suite;
2. runs `node scripts/dev/release.js --bump <level>`, which folds every `changelog.d/` fragment
   into `CHANGELOG.md` and bumps `.claude-plugin/plugin.json` and the README version badge;
3. commits `chore: bump to X.Y.Z (<PR title>)` to `main` and starts the host build;
4. sets the version in the `elgazzar-plugins` marketplace listing (needs the
   `MARKETPLACE_DEPLOY_KEY` secret, the private half of an SSH deploy key with write access
   on that repo only; without it the step is skipped with a warning);
5. comments the result on the PR.

A merge with no release label only adds its fragment; the next labelled merge ships every
fragment waiting in `changelog.d/`. Merged without the label? A label added after the merge starts
nothing; run the workflow by hand from `main` instead (Actions → "Release on labelled merge"
→ Run workflow, or `gh workflow run release.yml --ref main -f level=minor -f summary="…"`),
with the level and a one-line summary for the commit subject. To release by hand, run the same script locally
(`--dry-run` first). You don't need to do any of this in your PR.

Every push to `main` also rebuilds one generated branch per host: `store` (the Claude plugin
directory), `copilot`, `devin` and `codex`. Write `main` the Claude way and never commit to a
generated branch by hand; see [Host Branches](./host-branches.md) for what the converters do
and what can make a host build fail.
