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
   `README.md` feature table if it's user-facing), an entry in `skills/README.md`, and its
   pages in `llms.txt`. A change users will notice also updates the matching user guide
   chapter in `docs/user-guide/`. Keep every relative link working; see
   [Writing User Docs](./writing-user-docs.md#how-the-docs-are-organized).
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

Every PR into `main` needs exactly one release label before it can merge; the
`release-label` check (`.github/workflows/release-label.yml`) fails otherwise, and the `main`
ruleset requires that check, for admins too:

| Label | On merge |
|---|---|
| `release:patch` / `release:minor` / `release:major` | releases that level |
| `release:none` | releases nothing; the fragment waits in `changelog.d/` for the next release |

Pick it either way: tick one box under **Release** in the PR description (the PR template
lists the four), or set the label from the Labels menu. The check keeps the two in step and
the last change wins: a box ticked in the description sets that label and removes any other
release label; a release label set by hand moves the tick to it. The maintainer
picks the level; a release label also says the release gate ran. When a PR
with a release level is merged, `.github/workflows/release.yml`:

1. runs the suite;
2. runs `node scripts/dev/release.js --bump <level>`, which folds every `changelog.d/` fragment
   into `CHANGELOG.md` and bumps `.claude-plugin/plugin.json` and the README version badge;
3. commits `chore: bump to X.Y.Z (<PR title>)` to `main` with the `RELEASE_DEPLOY_KEY` deploy
   key (the only push the ruleset lets straight into `main`), which also starts the host build;
4. sets the version in the `elgazzar-plugins` marketplace listing (needs the
   `MARKETPLACE_DEPLOY_KEY` secret, the private half of an SSH deploy key with write access
   on that repo only; without it the step is skipped with a warning);
5. comments the result on the PR.

A label changed after the merge starts nothing. To ship fragments that are already on `main`,
run the workflow by hand from `main` (Actions → "Release on labelled merge" → Run workflow, or
`gh workflow run release.yml --ref main -f level=minor -f summary="…"`), with the level and a
one-line summary for the commit subject. You don't need to do any of this in your PR beyond
the label.

Every push to `main` also rebuilds one generated branch per host: `store` (the Claude plugin
directory), `copilot`, `devin` and `codex`. Write `main` the Claude way and never commit to a
generated branch by hand; see [Host Branches](./host-branches.md) for what the converters do
and what can make a host build fail.
