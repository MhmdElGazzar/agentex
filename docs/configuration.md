# Configuration

Project data falls into three kinds, each with one home:

| Kind | Examples | Home |
|---|---|---|
| Secrets | PAT, API tokens, passwords | `.env` (**only** these) |
| Project settings | tracker settings (Azure DevOps or Jira), login mode, KB settings | `config/project.json` |
| Environment data | portal URL, DB, API, test users, default OTP | `environments/<env>.json` |

**The JSON files never contain a secret.** A secret-valued field (`password`,
`token`) is either a plain string — acceptable only for team-known throwaway test
credentials like a shared QA password — or `{ "envSecret": "NAME" }` naming the
`.env` variable that holds the real value.

**Legacy projects keep working.** Everything below resolves the new files first and
falls back to the old `.env` variables (`QA_TARGET_URL`, `DB_*`, `AZURE_*`, `KB_*`)
when the files or blocks are missing.

## Walkthrough: setting up your first project

`/init-test` scaffolds all three: `config/project.json`, a sample
`environments/qc.json` (created only when you have no environment files yet; the
name is an editable default — the wizard reconciles it to whatever you choose),
and a secrets-only `.env` (gitignored automatically).
Fill them in:

1. `config/project.json` — your tracker block: the wizard asks **which tracker the
   project uses** (Azure DevOps, Jira Cloud, or none) and writes only that provider's
   block — `azure` (org/project/team) or `jira` (site/project key); plus the KB
   block (if you use `kb:` steps), and `defaultEnvironment`.
2. `environments/qc.json` — your portal URL, test users, defaults, and the `db` /
   `api` blocks if specs use `db:` / `api:` steps. Copy it to `uat.json` / `live.json`
   for more environments.
3. `.env` — the actual secret values.

## `config/project.json`

| Key | Purpose |
|---|---|
| `name` | Project name. |
| `defaultEnvironment` | Environment used when a run doesn't name one. |
| `azure.org` / `.project` / `.team` / `.assignee` | Azure DevOps settings (see [azure-devops.md](./azure-devops.md)); optional extras: `areaPath`, `iterationPath`, `bugTemplateId`, `testPlanId` (also the plan where `/execute-test` records outcomes for a `Story:` spec), `valueArea`, `environment`, `bugCategory`, `apiVersion`, `bugCacheDays` (bug filing's project-wide Bug mirror: Bugs changed in the last N days, default 365, `0` = off). A project configures **one** tracker block — `azure` or `jira`, never both (the wizard enforces it; the runtime fails closed on two). |
| `jira.site` / `.project` | Jira Cloud settings (see [jira.md](./jira.md)) — the site (bare name → `https://<name>.atlassian.net`, or a full URL) and the project KEY. No `.env` fallback exists for these non-secrets. |
| `jira.board` / `.assignee` | Optional: board id/name (steers sprint discovery on multi-sprint projects); default assignee email(s), comma-separated. |
| `jira.storyType` / `.subtaskType` / `.bugLinkType` / `.storyPointsField` / `.acceptanceCriteriaField` | Optional documented overrides: story issue type (default `Story`); the sub-task type for `[Testing]` tasks; the bug→story issue link type (`Relates` recommended); `bugCacheDays` (bug filing's project-wide Bug mirror: Bugs updated in the last N days, default 365, `0` = off); the site's Story Points custom field id; the custom field holding acceptance criteria. Each is asked once when needed and pinned here — never guessed. |
| `kb.baseUrl` / `.project` / `.org` | KB Ask settings (see [ask-kb.md](./ask-kb.md)). |
| `figma.fileKey` / `.token` | Figma design source for `ui-check:` steps (see [ui-check.md](./ui-check.md)) — the file key from your Figma URL, plus the token as `{ "envSecret": "FIGMA_TOKEN" }`. Environment-independent: the design is the same truth for qa/uat/live. |
| `viewports` | Optional named-viewport overrides for `ui-check:` steps, e.g. `{ "mobile": "414x896" }` (plugin defaults: desktop `1440x900`, tablet `768x1024`, mobile `390x844`). Read if present — no scaffold needed. |
| `login.mode` | How a run gets in: `"session"` = reuse the login the optimize-login skill saved (`test/.auth/<env>-<user>-state.json`, one file per environment and user; a run loads it into its browser and saves it again after a UI login); `"fresh"` = drive the login UI every run. Absent or unreadable → `fresh` (nothing to reuse, and a run never creates a saved session you did not ask for). Projects scaffolded by an older wizard say `"per-test"` — the same as `"fresh"`, and nothing rewrites it. |
| `testDesign` | `approval`: `"consolidated"` (one approval for the whole run, the default) or `"per-story"`; `independentCoverageCheck`: `true` by default (a fresh subagent reviews the planned cases against the story before the approval; `false` skips it). |
| `qaRecords` | Where the **QA watchlist** lives: one file per kind (`pendingQuestions`, `pendingRechecks`, `envIssues`, `deferredConditions`). By default these are Markdown files in a `qa-watchlist/` folder at the project root. Each file is created the first time something is recorded, never by `/init-test`. **Commit them**: they hold decisions. Paths must be project-relative and end in `.md` or `.jsonl`. See [qa-records.md](../references/tracker/qa-records.md). |
| `azure.workflow` / `jira.workflow` | Your tracker's state names for the `[Testing]` lifecycle (`devDoneStates`, `inTestState`, `qaStates`, `terminalStates`, `taskActiveState`, `taskClosedState`, `testCaseReadyState`, `closeOut.state` / `.assignee`, …), inside the **configured** tracker's block only. Every state is empty by default. An empty state means that step is not configured: the agent says so and skips it, and never guesses a state. See [task-lifecycle.md](../references/tracker/task-lifecycle.md). |
| `azure.analysis` / `jira.analysis` | Optional, read only by requirement-analysis (`/analyze-story`), inside the configured tracker's block: `commentHeader` (the comment's first line; `""` = the plugin's default wording), `commentLanguage` (`"en"`), `mention` (`"createdBy"`; `""` = no mention; also `assignedTo`, an email or a display name). Not scaffolded. An unknown key or a non-string value stops the run, naming the key. |
| `azure.reproSummaryRow` / `jira.reproSummaryRow` | Optional: `false` drops the summary row from a filed bug's repro steps. Absent means `true`. Not scaffolded. |
| `ci` | Optional CI gate policy (see [ci-quality-gate.md](./ci-quality-gate.md)), read if present — no scaffold needed: `{ "warningsFailGate": true, "retries": 3, "timeoutMinutes": 60, "flakyFailsGate": false }` (the built-in defaults). `warningsFailGate` — warnings fail the gate (exit 1); `retries` — automatic retries for BLOCKED outcomes only; `timeoutMinutes` — per-attempt wall-clock budget; `flakyFailsGate` — FLAKY concludes BLOCKED (exit 2, never auto-retried). `ci_gate.js` CLI flags override per pipeline (flags > config > defaults). |

The plugin-owned blocks above (`testDesign`, `qaRecords`, `<tracker>.workflow`,
`<tracker>.reproSummaryRow`) are read with their real types and merged
key by key over the defaults. A malformed value is a config error (exit 2) that names the
key and the accepted values. An unknown key inside one of these blocks is an error too, so
a typo can't silently keep a default. `/init-test` and the setup wizard write the blocks for
a new project, and `/update-agentex` adds any that are missing to an existing one. Neither
ever rewrites a block you already have. The `[Testing]` task list is not one of them: it
lives in `config/estimation.json` `tasks[]` (below), its one source.

## `config/estimation.json`

Your team's estimation method for `/estimate-sprint` and `/estimate-story`: which `[Testing]`
tasks every story gets and the range of hours each one takes. It is the one source of the
`[Testing]` task list (no file → the five starter tasks). It belongs to you and is
**committed** with the project (it holds no secret). It does not exist until the first
estimation run proposes it — from the Original Estimates of your team's last closed sprints,
or as labelled starter defaults — and you approve that run.

| Key | Purpose |
|---|---|
| `schemaVersion` | Always `1`. |
| `tasks[]` | `{ "name", "enabled", "minHours", "maxHours" }` per task, in creation order. Titles become `[Testing] <name>`; only enabled tasks are created; each task's hours fall within its min and max. |
| `factors` | `{ "<factor>": <weight> }` — what each story is rated on (0–4). A weight of 0 keeps a factor on the screen without moving the hours; at least one weight must be positive. |
| `source` | Where the numbers came from: `kind` (`history` or `starter-defaults`), `sprints` (how many past sprints the proposal asked for), the sprint names, tasks counted/skipped, the date. A record — editing it changes nothing. |

**Validation.** An invalid file stops the run before anything is read or estimated, naming the
file, each problem and its entry — for example JSON that can't be parsed, `minHours` greater
than `maxHours`, a missing / non-numeric / non-positive min or max, no enabled task, two tasks
with the same name (case and spaces ignored), no factor with a positive weight, a
`source.sprints` that isn't a positive whole number, an unknown key, or an unknown
`schemaVersion`. AgenTeX never repairs, reformats or replaces the file — not on a run, not
on `/init-test`, not on `/update-agentex`.

**Rebuilding.** Once the file exists, past sprints are never read again. To re-propose it from
your board, delete or move it; the next estimation run proposes a new one.

## `environments/<env>.json`

| Key | Purpose |
|---|---|
| `portalUrl` | The target under test (required). |
| `defaults` | Static test values: `otp`, `captcha` and project-specific keys. `password`, the shared test credential, is a secret field: the wizard writes `{ "envSecret": "DEFAULT_PASSWORD" }` and puts the value in `.env`. A plain string still works and the scan warns on it. |
| `users` | Test accounts keyed by a descriptive handle (`valid_user`, `expired_user`, …) that specs refer to ("login as expired_user"). Fields free-form: `phone`, `role`, `idNumber`, `password`, `notes`, … A user without `password` uses `defaults.password`. |
| `db` | `server`, `port`, `name`, `user`, `password` — for cataloged `db:` steps. |
| `api` | `baseUrl`, `token` — for cataloged `api:` steps. |
| `nonProduction` | Optional, `true` only. Marks the environment as safe for the suite wizard to create missing test data through the UI (after your one consent on the exact list). Anything else (absent, `false`, the string `"true"`) means no data is ever created there. Add it by hand; the setup wizard keeps it on re-save. |
| `users.<name>.disabled` | Optional, a short reason string such as `"account locked after 5 failed sign-ins"` (`true` also works, with no reason). Marks a test account the suite wizard must never sign in as: the wizard lists it greyed out with the reason, never preselects it, and refuses to collect test data with it. Add it by hand; the setup wizard keeps it on re-save. Honoured by the suite wizard only; a UI run that names the user in a spec still uses it. |
| `mobile` | `platformName`, `automationName`, `app` (or `appPackage`+`appActivity` / `bundleId`), `deviceName`, `platformVersion`, optional `udid` — the Appium target for [mobile testing](./mobile-testing.md). **Opt-in**: the scaffolded sample has no `mobile` block; add one only if you test a native app (example below). |

An opt-in `mobile` block (Android emulator, local `.apk`):

```json
"mobile": {
  "platformName": "Android",
  "automationName": "UiAutomator2",
  "app": "/absolute/path/to/app.apk",
  "deviceName": "emulator-5554"
}
```

Selecting the environment at run time: "run on uat" / `env: uat` in a spec →
`environments/uat.json`; otherwise `defaultEnvironment`. Naming an environment
that has no file is an error (available environments are listed) — never a silent
fallback.

## `.env` — secrets only

| Variable | Purpose |
|----------|---------|
| `AZURE_PAT` | Azure DevOps PAT — read from `.env` by the bundled tracker scripts (bug filing, estimation, test design, test-plan updates) and sent only in the Authorization header. Never printed or passed. |
| `JIRA_EMAIL` / `JIRA_API_TOKEN` | Jira Cloud credentials (the token comes from id.atlassian.com API tokens) — read from `.env` by the same bundled tracker scripts and sent only in the Authorization header (`Basic base64(email:token)`). The email is credential material too: never printed or passed. Fill only your tracker's keys — unused keys stay empty. |
| `SQLCMDPASSWORD` | DB password — read natively by `sqlcmd` from the env; never on a command line. |
| `API_TOKEN` | Bearer token for cataloged `api:` requests. |
| `KB_ASK_API_KEY` | KB Ask shared secret (`x-api-key`). |
| `FIGMA_TOKEN` | Figma personal access token for `ui-check:` design baselines — sent as the `X-Figma-Token` header by the bundled runner; never printed or logged. |
| *(your own)* | Any variable referenced by an `{ "envSecret": "…" }` field — e.g. `SQLCMDPASSWORD_UAT`, `QA_TESTER_PASSWORD`. |

## Keeping a project current — `/update-agentex`

Updating the plugin never touches your project: everything `/init-test` scaffolded
stays at the conventions of the plugin version that created it. After a plugin
update, run **`/update-agentex`** in each project — it detects the setup state from
your files and migrates folder structure, config schemas, the secrets-only `.env`
split, the `integration/` catalog folder name, `.gitignore` and `CLAUDE.md` entries
to the installed version's conventions. Refactor/merge, not re-scaffold: your values
(URLs, users, secrets, specs, run history) are carried, never reset.

- **Clean git tree required** — the command aborts on uncommitted changes; git is
  the rollback (no self-made backups). `.env` is gitignored, so it is rewritten
  loss-proof instead: every value is written to its committed JSON home *before*
  its legacy key is removed.
- **Version stamp** — `.agentex/version.json` records the plugin version the
  project matches. `/init-test` writes it at scaffold time; every migration
  refreshes it. A project without a stamp (created before stamping existed) is
  inferred from its files on the first run.
- **Yours stays yours** — spec files under `test/`, old `executions/` run folders,
  and user-filled catalog files are never rewritten; convention drift in them is
  flagged in the report instead. A renamed skill still named in your files
  is flagged the same way and never rewritten.
- Safe to re-run: an up-to-date project reports `already up to date` with zero file
  writes. If a run is interrupted, commit the partial state (or roll it back with
  `git restore`), then re-run — the next run completes the remaining migrations
  from detected state.

## Permissions

Plugin manifests can't ship permission rules. Copy the `permissions` block from
[`settings.example.json`](../settings.example.json) into your project's
`.claude/settings.json` (merge with anything already there). This pre-approves what a
run actually issues — `playwright-cli` and the plugin's bundled `node` scripts (which now
carry every tracker flow: bug filing, estimation, test design, test-plan updates) —
puts `curl` / `sqlcmd` behind a prompt, pre-approves the read-only `adb`/`xcrun simctl` commands and
`npx appium --version` / `server` / `driver list`, prompts before destructive or
code-running device actions (`adb` uninstall / reboot / `pm clear` / `logcat -c`,
`xcrun simctl` erase / uninstall / `spawn`, `npx appium driver|plugin install`), and denies
reads of `.env`/key material plus edits to your application's source. Claude Code checks
`deny` first, then `ask`, then `allow`, so an `ask` entry carves a prompt out of a broader
`allow` entry.

Two of those entries need your attention rather than a blind copy, and the file's
`//notes` say so as well:

- **`Bash(node:*)`** is what stops a run halting at a prompt for every bundled script.
  It also permits any other node command. To narrow it, swap it for
  `Bash(node <installed plugin path>/skills:*)` — `/plugin` prints that path.
- **`Edit`/`Write`/`MultiEdit(./src/**)`** protect your application source only if it
  really lives in `./src`. Repoint them at your actual source folder; the agent never
  needs to write there (it writes under `test/` and `executions/`).

## Secret-handling rules

- JSON config files and catalog files hold env-var **names**, never secret values.
- Claude may read config keys but must never print or pass secrets.
- DB and tracker secrets are read from the environment or `.env` by the tools themselves
  (`SQLCMDPASSWORD` by sqlcmd, `AZURE_PAT` / `JIRA_EMAIL` + `JIRA_API_TOKEN` by the bundled
  tracker scripts), never placed on a command line.
