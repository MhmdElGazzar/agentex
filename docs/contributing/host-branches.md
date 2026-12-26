# Host Branches

AgenTeX is written once, as a Claude Code plugin, on `main`. Every other host gets its own
branch, generated from `main` on every push by `.github/workflows/hosts.yml`. Nobody edits a
generated branch by hand.

| Branch | Host | Store it feeds |
|--------|------|----------------|
| `store` | Claude Code | Claude plugin directory |
| `copilot` | GitHub Copilot (CLI and VS Code) | awesome-copilot (pins the `copilot-v<version>` tag) |
| `devin` | Devin Desktop / Devin CLI (formerly Windsurf) | devin-marketplace (pins a sha; `devin-v<version>` tag) |
| `codex` | OpenAI Codex (CLI and app) | Codex Plugin Directory |
| `antigravity` | Google Antigravity (app and CLI) | none yet; installs from this repo |

## Installing a host branch (for testing)

Each generated branch is its own marketplace, so it installs straight from this repo:

**GitHub Copilot CLI**
```
copilot plugin marketplace add MhmdElGazzar/agentex#copilot
copilot plugin install agentex@agentex-copilot
```
Fallback: `git clone -b copilot https://github.com/MhmdElGazzar/agentex.git agentex-copilot`,
then `copilot plugin install ./agentex-copilot`. Update with
`copilot plugin marketplace update agentex-copilot` and `copilot plugin update agentex`.

**OpenAI Codex**
```
codex plugin marketplace add MhmdElGazzar/agentex --ref codex
```
Then open the ChatGPT desktop app (Codex), go to the Plugins Directory, pick **AgenTeX**
and install it. The Codex CLI only adds marketplaces; installing happens in the app. Update with
`codex plugin marketplace upgrade agentex-codex`.

**Devin**: add `{"source": "github", "repo": "MhmdElGazzar/agentex", "ref": "devin"}` to
`requiredPlugins` in `.devin/config.json`.

**Google Antigravity** (run `agy update` first: the browser note needs `IsDaemon`, which 1.6.4 has
and 1.1.1 does not)
```
agy plugin install https://github.com/MhmdElGazzar/agentex/tree/antigravity
```
Keep the `/tree/antigravity` part. Without it `agy` installs `main` through its own Claude
import, which leaves `${CLAUDE_PLUGIN_ROOT}` unresolved in the skills. Check with
`agy plugin list`. In the app, commands appear under their own name (`/init-test`). The CLI lists
them with the plugin prefix (`/agentex:init-test`); typing the short name finds them. To update, run
the install command again; `/update-agentex` still migrates the project but can't update the plugin
itself here.

## What this means when you change `main`

Write it the Claude way. You never write host-specific text in a skill. The converters handle
the differences:

- **`${CLAUDE_PLUGIN_ROOT}`**: on hosts that don't expand it in skill text, it becomes
  `<agentex-root>`. A short note under each skill's frontmatter tells the model what that
  stands for.
- **Commands**: Devin, Codex and Antigravity get them as user-invoked skills (`commands/x.md` →
  `skills/x/SKILL.md`). When a skill of the same name already exists, the command becomes
  `skills/x-command/`. Every `/x` mention in instruction text becomes that host's syntax:
  `/agentex:x` on Devin, `$agentex:x` on Codex, plain `/x` on Antigravity. On Codex an
  `agents/openai.yaml` beside each one stops Codex from starting it on its own.
- **Agents**: Codex plugins can't ship agents, so they move to `references/agents/`, and the
  note tells Codex to spawn them as native subagents. Antigravity loads them, but under its own
  tool names, so `agentHeaders` rewrites each `tools:` line.
- **Browser sessions**: in trial runs on Windows, Antigravity ended a command's child processes
  when the command returned, so a `playwright-cli` browser closed between steps. Its SDK docs
  describe `IsDaemon` as the way to start a process that outlives its command. On macOS the
  browser stayed open. A second note, only in the skills and the agent that drive a browser, tells
  the model to keep the opening command running; it works on both.
- **Manifest**: the `antigravity` branch keeps `.claude-plugin/`, which the scripts read the
  version from, so its own manifest goes to `.antigravity-plugin/plugin.json`, as Antigravity's
  docs ask for such a repo.
- **Project instructions**: Antigravity ignores `CLAUDE.md`, so the scaffold and the
  migration write `AGENTS.md` there. Its overlay replaces `scripts/lib/guide_file.js` and
  migration 06, and `projectGuide` renames the file in the instruction text and in
  `migrate.js`. A new `AGENTS.md` includes the project's `CLAUDE.md` or `.claude/CLAUDE.md`
  when it has one, with an `@[CLAUDE.md](CLAUDE.md)` line, so there is one text to keep. In
  trial runs Antigravity didn't include a file that is a link to somewhere outside the
  project, so the script warns instead; an `AGENTS.md` that is such a link is not written. The
  script also warns when Antigravity won't read the text as written (over 24,000
  bytes, or `@path` imports). A project already stamped at the installed version stops the
  migration early, so a note sends the user to `/init-test` there. When you change
  `guide_file.js` or migration 06 on `main`, check whether the overlay's version needs the
  same change.
- **Approvals**: in trial runs on Windows and macOS (its docs don't say), Antigravity dropped a
  subagent's approval request after about 60 seconds. A note in the skills that dispatch an
  executor tells the user before the dispatch and offers one rerun when a request expired.
- **Sandbox**: Antigravity runs commands without network, and its sandbox may hide `.env` and block
  writes to `.git`. The note in every skill names what to run outside it: the bundled scripts that
  need the network or read `.env`, and what writes to `.git` (`git add`, `git commit`, the hook
  install). When you add a script that needs the network or `.env`, add its name to that note in
  `hosts/antigravity/host.json`. The notes for the browser and for approvals go to listed files
  only, so add a new skill that drives a browser or dispatches an executor there.
- **`AskUserQuestion`** is renamed to each host's ask tool.

A change only breaks a host build when a converter can't handle it, and then the build fails
loudly and publishes nothing. The usual causes:

- A skill description longer than 1024 characters (the Agent Skills limit on Copilot, Devin,
  Codex and Antigravity).
- A skill whose `name` doesn't match its folder.
- A folder under `skills/` with no `SKILL.md`.
- A command with no `description`.
- An agent whose `tools:` names a tool with no mapping in `hosts/antigravity/host.json`.

Run the host tests before you push:

```
node scripts/hosts/build_host.test.js     # builds every host from HEAD; commit first
node scripts/hosts/build_host.js --host codex --list   # see exactly what a host gets
```

## How a build works

`scripts/hosts/build_host.js --host <name>` reads `hosts/<name>/host.json` from the commit it
builds, then:

1. Exports the tree and drops what no host ships: `evals/`, `*.test.js`, test golden
   fixtures (`skills/*/scripts/golden/`), `.github/`, `.gitattributes`, `hosts/`,
   `scripts/hosts/`. Then it drops the host's own `exclude` list. The non-Claude hosts also
   drop `docs/contributing/`, because it documents `main` and the converters would rewrite its
   Claude examples, and `skills/browser-testing/`, a deprecated CI forwarder with no
   `SKILL.md` that their stores reject.
2. Runs the host's `transforms`, in order (`scripts/hosts/transforms.js`).
3. Copies `hosts/<name>/overlay/` on top, for files only that host gets, or its own version
   of a shared one.
4. Runs the host's `guards` (`scripts/hosts/guards.js`). Any finding fails the build.
5. Commits on top of the branch's current head, so the branch only fast-forwards. An
   unchanged tree makes no commit. It refuses, and pushes nothing, when that head wasn't
   made by the builder (a hand edit is never silently overwritten), or when the source is
   older than the one the head was built from (a re-run of an old workflow run never rolls
   the branch back). The workflow itself runs only for `main`.
6. With `tag` set, the first build of a **new** plugin version also pushes
   `<host>-v<version>`. Stores that pin a tag or sha (Copilot, Devin) need one. The version a
   branch was created at is never tagged, because it wasn't released there.

A refused build exits 2 with the reason in its JSON line. To recover from a hand edit, move
the branch back to its last generated commit and make the change on `main` instead.

Everything happens in git objects and a temporary index. Your working tree is never touched.

## Adding a host

1. Add `hosts/<name>/host.json` with a `target.branch`, the `transforms` it needs and the
   `guards` its store enforces. Copy the closest existing host as a starting point.
2. Add the host to the matrix in `.github/workflows/hosts.yml`.
3. Add a contract test for it in `scripts/hosts/build_host.test.js`. It should cover what the
   built tree must and must not contain.
4. Certify it before the first store submission: install the generated branch in the real
   host, then run one sequential spec with an approval gate, one parallel run and one `api:`
   step.

The research behind each host's settings, with sources, is summarised in the `description`
field of its `host.json`.
