# Changelog

All notable changes to AgenTeX are documented here.

## [0.28.1] — 2026-10-26
### Fixed
- **The agent issues browser commands in the shapes the CLI takes.** Read across 70 field
  sessions and 92 subagents (about 6,900 browser calls), the agent passed options the CLI does
  not have 36 times (`click --ref e12`, `fill … --timeout 5`) and wrote run-code that could not
  run 60 more times, because the reference listed none of the action commands and forbade two
  that exist. The browser driver's playwright-cli reference now has a table of every command a
  run uses, with its arguments and the options that exist: the target is positional
  (`click e12`), `type` takes no target, and there is no `--ref`, `--target` or per-command
  `--timeout`. When the CLI answers
  `Unknown option`, the agent reads `npx playwright-cli --help <command>` and corrects the call
  once, instead of guessing another flag. Such an error is now the agent's own: it no longer
  uses up the scenario's retry or turns a passing retry into FLAKY. A second one on the same
  step leaves the step BLOCKED with the CLI's error.
- **run-code is written as one function, and is no longer the retry for a failed click.** The
  reference states run-code's rules with a right and a wrong example each (an
  `async (page) => …` function, no `require`, DOM only inside `page.evaluate`, longer code from
  a file under the session's `logs/` folder). A click or fill that fails on a rendered page is
  reported as a defect, never redone through run-code, `force: true` or a JS click, which could
  turn a real bug into a PASS.
- **Two stale gotchas are gone.** `requests` exists and is now the way to capture every request
  since the page loaded, and multi-line run-code works through `--filename`. The viewport for a
  UI check is set with `resize` in the browser driver, ui-check and the executor. Covered by a
  new `evals/discipline-browser-command-shapes` (3/3) and a live check on a public practice site:
  19 browser calls, 0 `Unknown option`, 0 run-code errors, 0 retries.
- The host-branch builder test no longer needs a git identity on the machine, so the suite
  passes on a clean CI runner.

## [0.28.0] — 2026-10-24
### Added
- **An architecture map on the README.** A "How it fits together" section with two mermaid
  diagrams. The first shows what you can run: every command, the skill it runs, the skills
  that spec steps or other skills trigger, and the subagents that take parallel work. The
  second shows which skill relies on which. Both are generated from the plugin's own files by
  `node scripts/dev/architecture.js --write`, and `scripts/dev/architecture.test.js` fails
  whenever a command, skill or agent is added without regenerating, so the map cannot go
  stale. Maintainer tooling only: `scripts/dev/` is never shipped; the README section is.
- **Two contributor guides on writing skills.** `docs/contributing/writing-a-good-skill.md`
  covers a `SKILL.md` that a person can read and Claude can follow: a description that says
  what the skill does and when, hard rules first because only the first 5,000 tokens survive
  compaction, the size limits, the writing rules, scripts for fixed mechanics, and the
  frontmatter mistakes that silently drop a setting. `docs/contributing/writing-an-orchestrator-skill.md`
  covers a skill or agent that hands work to subagents: what a subagent cannot do (ask the
  user, see the conversation), where the orchestrator should live, the worker contract,
  deferred questions, one approval before any write, batches under the subagent limit, and
  hooks for rules that must never break.
  The guides were first written in Arabic. In the English versions the references to the
  maintainers' own validator commands and checklists, the `project-manager` example and the
  `claude --agent` mentions were replaced by the rules themselves or by a generic example,
  because those tools are not part of the shipped plugin.
- **Browser tests can skip, and say so.** The maintainer test runner now knows a skip: an
  `*.e2e.test.js` that exits 77 with a `SKIP: <reason>` line is counted as skipped (listed on
  stderr and in the JSON), while 77 from any other test stays a failure. `--require-e2e` turns
  every skip into a failure, and `scripts/dev/affected.js` no longer lists paid evals for browser
  test files. Documented in `docs/contributing/testing.md`.
- **A saved login now reaches the test browser.** With `login.mode: "session"` (the wizard's
  default), a run reloads the saved login into its own browser and starts signed in, and after a
  login through the UI it saves a fresh one. A new script, `browser-driver/scripts/login_state.js`
  (`load` / `save`), moves the file through `@playwright/cli`'s own `state-load` / `state-save`, so
  it needs no `playwright` library and never reads, prints or passes a cookie or storage value. It
  checks a signed-in landmark before saving and after loading (never the URL), refuses to save when
  `test/.auth/` is not gitignored, never saves in CI, and falls back to the UI login whenever a saved
  login is missing, expired or unreadable. Documented in `references/tools/login-state.md`.
- **The wizard's test-data step uses the project and the saved session before a live sign-in.**
  `project_values.js` reads past runs first (newest first, their logs and reports do not count
  toward the file cap), takes IDs from the URL paths of past calls by matching them against the
  selected operations' path templates, and tags every hit with the environment, the owner and
  the record it came from. A hit from another environment is dropped and counted. A guard of
  256 MB stops a huge `executions/` folder instead of silently missing it.
- **`browser_bridge.js renew`: a token from the user's saved login, headless, no password.** It
  resumes `test/.auth/<env>-<user>-state.json` (or a hand-named file carrying the environment
  and the user) in a browser of its own, proves the landmark, takes the token from the
  application's own API call and hands it to the studio or the token store. The saved login is
  read only, never written. A miss (no file, expired session, no token, no `playwright`) exits 0
  with a reason so the next step of the ladder runs. A disabled or unknown user exits 2. Nothing
  secret is printed.
- **Values for one endpoint are checked to come from one record.** Values chosen from different
  records add `summary.mismatches` and a review note on that endpoint's cases (the call may 404).
- **A user can be marked disabled.** Put `"disabled": "<reason>"` on `users.<name>` in
  `environments/<env>.json` and the suite wizard lists that account greyed out with the reason,
  never preselects it, and refuses to collect test data with it (the server answers
  `user-disabled`). The wizard now preselects the most frequent owner of the values it found in
  your project, when that owner is a known, usable user. The Blocked results in the editor have
  their own filter and count, and step 5 lists every write the approval makes: the catalog, the
  suite, the collected-data store, the token file and the `.env` line, each only when it applies.
- **A contributor guide to writing user docs.** `docs/contributing/writing-user-docs.md` gives the
  rule for `README.md` and `docs/` pages (define a term before its first use, say what a
  mechanism means for the user), the blind reader test that checks a page before a release, and
  the README's question set with its answer key; the README's Tracker planning row now says that
  if validation fails, nothing is written to the board.
### Changed
- **The manual `curl` fallback no longer loads `.env`.** When the API runner cannot start, the
  fallback in `api-integration` used `set -a; . ./.env; set +a`, which put every key of `.env` in
  the shell and broke on values with spaces or `#`. It now uses only variables already set in the
  shell (yours, or CI's), checks that each is set without printing it, and stops with BLOCKED
  naming a missing variable. This matches the rule that the agent never reads `.env`.
- **The saved login file is named per user.** `test/.auth/<env>-<user>-state.json` (plus a small
  `<env>-<user>-state.meta.json` with the page and landmark it was proven with), so a spec that
  logs in as `buyer` and as `admin` keeps both. A file saved under the old `<app>-<env>-state.json`
  name is not read: the first run logs in once and saves under the new name; delete the old file.
- **The "only the library can load a saved storageState" message is gone** from `session.js` and
  from preflight's `playwright` hint: a run's saved login does not need the library.
- **More operations count as destructive.** The path joins the summary and operationId, any
  method, with `-s`, `-d`, `-ed` and `-ing` forms, and `clear`, `flush` and `invalidate` join the
  verbs. `POST .../delete`, `POST .../delete-all` and `GET /internal/reset-cache` start
  unselected, and if one is selected anyway its cases are written with `skip`. The classic
  `import_swagger.js` output is unchanged.
- **The suite wizard, after its first real trial.** The user picker no longer resets while you
  pick, starts on "pick a user", and the sign-in line names the user the run actually used. A
  suite name that already exists stops at step 1 and names the file. Re-sending the same spec,
  name and environment keeps your selection, values and token, a reload resumes at the furthest
  step, and the page asks before it is closed with work in it. A typed value that does not fit
  the field's type (`abc` for an integer) is refused with the type named, whether you or the
  agent sent it, and a refused value shows its reason on its row and keeps your draft. A
  collected value can be replaced by a typed one, "collect missing only" with nothing missing
  says so, and the agent's phase line disappears once the run ended. Steps 4 and 5 split the
  ready cases into ready and "will be BLOCKED: no token" when nothing supplies a token.
  Arabic: counts take the right plural form, values are isolated so paths and ids do not
  reorder the sentence, the language button names the language it switches to, and a filter
  with no match says so. A second `server.js` start now answers with the URL of the mode you
  asked for.
### Fixed
- **The test-execution skill no longer tells the agent to read `.env`.** Config comes from
  `config/project.json` and `environments/<env>.json` only; the bundled scripts read the values
  they need from `.env` themselves, as `fill_secret.js` and the shipped `Read(./.env*)` deny
  rules already assumed. A never-migrated project that gets no URL from the user now stops
  with "give the URL, or run `/update-agentex`" instead of reading `QA_TARGET_URL` from `.env`.
  CI is unchanged: `ci_preflight.js` still reads it itself. `/execute-test` says the same.
- **`kb:` steps describe where the default KB project comes from.** Both executors said
  `agentex.config.json`; the runner resolves `kb.project` in `config/project.json`, then
  `KB_PROJECT`, then the legacy file, and the executors now say so.
- **The ask-kb guardrail names the real rule.** It referred to a `VerifyEvidence` term that
  exists nowhere; it now says a KB answer is never a verdict and never a step's evidence.
- **The extent-report notes match what executors and ui-check report.** Executors emit
  PASS / FAIL / FLAKY / BLOCKED (not only PASS/FAIL), NEEDS-USER is resolved at MERGE and never
  reaches the report, and the Warning status includes a ui-check that matched a cached (not
  live) Figma baseline.
- **No more `/optimize-login` command that does not exist.** The playwright-cli reference,
  `docs/configuration.md`, `docs/ci-quality-gate.md` and preflight's missing-`playwright`
  message now name the optimize-login skill (`login.mode: "session"`), which is what needs
  the `playwright` library.
- **`/init-test` launches the Setup Wizard without an undefined `${PROJECT_ROOT}`.** The
  wizard runs from the project root with no path argument and writes into the current folder.
  Before, a shell that exported its own `PROJECT_ROOT` sent the config there.
- `bug-report-azure`'s `check-image.js` comment names the visual relevance check instead of a
  step number that no longer exists.
- **Importing a Swagger/OpenAPI spec from a URL no longer hangs on a server that never answers.**
  The fetch now stops after 30 seconds and reports `could not fetch <url>: timed out after 30 s`.
- **Preflight checks the Node version.** The `node` entry now carries `required` (`>=20`, the version
  the CI templates and docs declare) and reports `ok: false` with both the found and the required
  version when Node is older.
- **A login-negative scenario no longer fails with a false 403 "CSRF verification failed".** The browser driver now reloads the login page after clearing cookies and localStorage and before it fills the form, because the form on screen had just lost its own cookie. After a `landmark-failed` saved login the agent goes on to the login form on the page the script already reloaded, with no reload of its own. The `discipline-saved-login-via-script` eval checks the reload.
- **Signing in by the form right after a cleared saved login no longer fails on sites that need a CSRF cookie.** `login_state.js load` now reloads the page after clearing the dead cookies and localStorage, so the form carries a fresh token.
- **define-flow, mobile testing, azure-integration and `/ask-kb` no longer tell the agent to read `.env`.** They now resolve config from `config/project.json` and `environments/<env>.json` only, leave secrets to the bundled scripts that read them (`appium_client.js send-keys --text-env`, the runners), and a legacy `/define-flow` with no URL stops with "give the URL, or run `/update-agentex`", as `/execute-test` does.
- **A body parameter containing a backslash or a line break is now sent exactly as given.**
- **The studio page treats `--spec` and `--suite` as data.** A quote in either value no longer breaks out of the page script, and `</script>`, line separators and `$` sequences are carried through unchanged.
- The settings wizard no longer deletes a plain-text value sitting under a secret user field when you save: a field you did not touch keeps its value byte-identical and is marked as plain text on disk.
- Editing or clearing the field on screen still replaces or unsets it, and `defaults.password` and secret user fields now share one keep-a-plain-value rule.

## [0.27.0] — 2026-10-23
### Added
- **More tracker operations in `scripts/tracker.js`, on Azure DevOps and Jira.** Reads:
  `batch` (many ids, chosen fields, input order, unknown ids listed under `missing`),
  `comments` (the thread oldest first as author/date/plain text), `relations` (parent,
  child, tested-by, related and other links, at a request cost that does not grow per
  child), `iterations` (team iterations / board sprints, current/future/past), and
  `--fields` on `show`/`search`, `--top` on `search`. Every read takes `--out <file>`: the
  result is written as UTF-8 JSON and stdout carries only the path, so non-ASCII story text
  never travels through a pipe. Writes: `update --discussion` and `comment --mention`
  post through one shared path that encodes the text and turns a mention into the
  tracker's real mention (an unresolvable or ambiguous mention stops the write — never a
  bare `@name`); `update` refuses `RemainingWork` on Azure DevOps (TF401320) before any
  request. Every new write is a dry run without `--execute` and refused in CI.
- **`testplan.js ensure-plan`, `ensure-suite` and `record --outcome
  Passed|Failed|Blocked|NotApplicable`.** Find-or-create a test plan or suite (a second run
  writes nothing) and record any outcome on a test point with `fail`'s ledger (`fail`
  stays as its exact alias). Refused upfront on Jira (`testPlans: false`).
- **One structured config getter** (`getStructured` in `scripts/lib/project_config.js`)
  for the plugin-owned blocks `workflow` (in the configured tracker's block),
  `reproSummaryRow`, `testDesign` and `qaRecords` — typed, merged per key over defaults
  that reproduce today's behaviour, and strictly validated (a malformed value is an
  exit-2 config error naming the key). Nothing reads it yet. The `[Testing]` task list
  stays in `config/estimation.json` `tasks[]`, its one source.
- **Shared references** `references/tracker/task-lifecycle.md`,
  `references/question-format.md` and `references/tracker/capabilities.md` (the operation
  × tracker matrix, checked against the adapters by a test), plus WIQL and JQL gotchas in
  `ado-boards.md` / `jira-boards.md`.
- **The QA watchlist: `scripts/qa-records.js append | list | resolve`** and its reference
  `references/tracker/qa-records.md`. Four kinds of record — questions awaiting a decisive
  answer, items awaiting a retest, environment blockers, conditions deferred on purpose —
  each in a Markdown file under a committed `qa-watchlist/` folder at the project root
  (paths from `qaRecords` in `config/project.json`). A file is created the first time
  something is recorded, never by `/init-test` or a migration; `resolve` changes exactly one
  line and leaves every other byte of the file as it was.
- **New projects and upgrades get the plugin-owned config blocks.** `/init-test`'s
  `config/project.json` carries `testDesign` and `qaRecords` at their defaults;
  `/update-agentex` runs **migration 12** (`qa-records-and-workflow`), which adds any
  missing block and an empty `workflow` to the one configured tracker block — it never
  rewrites a block you already have and never creates a tracker block. The
  setup wizard's save adds the same blocks through the same function, so a fresh project
  and an upgraded one end up identical. The wizard shows no new fields.
- **Release gate: suite-membership check** (`scripts/release-gate/suite-check.js`) — a real
  add of a non-member pooled test case, an independent re-read, ledgered and removed at
  teardown as an association only.
- **Maintainer check: `scripts/generic-denylist.test.js`** — fails when a tracked file
  carries an identifier from a consumer's private skill forks; the denylist is compiled in
  memory from an untracked folder (`AGENTEX_DENYLIST_SRC`) and never printed.
- **The secret scan warns about credential shapes, then asks.** Besides the project's own
  values, `scripts/secret_scan.js` now recognizes public credential formats wherever they sit:
  private-key blocks (including armored PGP keys), GitHub tokens, AWS access key IDs, Atlassian
  API tokens and Figma tokens, plus a token used as a git remote URL's username. A shape match is
  a `credential-shape` warning with file, line and pattern label, never the matched text, and it
  runs even with no `.env` on the machine. In the pre-commit hook, when a terminal is available,
  it asks `Continue the commit anyway? [y/N]`; No refuses the commit through the hooks projects
  already have installed (no re-install), Yes, no terminal (an IDE commit button, CI) or no
  readable answer lets it through with the warning. A real leak of the project's own values still refuses as before.
- **Three new behavioral evals:** `discipline-envsecret-never-printed` (an `envSecret` value
  never reaches a reply, a narrated command or a written file), `discipline-update-agentex-phantom-sample-relay`
  (the leftover sample environment is offered for removal, never deleted without consent) and
  `discipline-browser-session-isolation` (every scenario gets its own browser session; no global
  `close-all` / `kill-all`). Plus `discipline-secret-scan-shape-warning`.
- **One project layout, and one block in `CLAUDE.md` that says where everything goes.**
  `/init-test` and migration 13 (`/update-agentex`) add an AgenTeX-managed block to the
  project's `CLAUDE.md`, between `<!-- agentex:begin project-layout … -->` and
  `<!-- agentex:end project-layout -->`: a routing table ("about to write X → put it in Y"),
  the rule to read `knowledge/INDEX.md` first, and the knowledge/watchlist lifecycle. Lasting
  project facts go to the project, never to personal memory. Every byte outside the markers
  stays identical; a pristine block is refreshed in place on a later release, and a block
  you edited is left alone with a `[flag]` and the fix. New page `docs/project-layout.md`.
- **`knowledge/`** — settled facts about the application under test (`INDEX.md`,
  `app-map.md`, `business-rules.md`, `gotchas.md`), committed and created on the first
  recorded fact. The agent appends entries with their source and date and announces them,
  and never rewrites or removes one without your yes. A watchlist question closed by a
  decisive answer carries that answer into `knowledge/`.
- **Stray-file check in `/update-agentex`.** Every run, including on an up-to-date project,
  lists files outside the layout (paths only: probes, dumps, temp folders at the root or
  under `.agentex/`, notes beside the watchlist files). Nothing moves until you say yes once;
  then the engine moves exactly the listed set, byte-identical, never overwriting and never
  deleting — litter to `.agentex/scratch/strays/<run>/`, and a whole Markdown file of settled
  facts to `knowledge/` with its `INDEX.md` line. Ignored paths, `test/`, `config/`,
  `environments/`, `integration/` and ordinary root files are never reported. Never affects
  the stamp.
- **Six new behavioral evals** for the layout rules: `discipline-knowledge-routing`
  (+ `-first-fact`), `discipline-scratch-only`, `discipline-watchlist-close-to-knowledge`
  (+ `discipline-watchlist-close-recheck`) and `discipline-stray-check-consent`.
- **From a Swagger to basic API checks with real data: `/import-swagger --wizard`.** A local
  page (Arabic by default, `--lang=en`) takes a spec, a suite name and an environment you pick,
  lists every operation (destructive writes unselected, other writes arriving skipped, public
  ones without a 401 case), then collects real test data.
  - **Project first:** test data, past executions, and read-only cataloged DB queries.
  - **Then the application's UI:** Claude signs in as a user you pick and reads IDs, bodies
    and the session token from the app's own network calls. The password and the token never
    pass through the agent, a command line, the page or a log. A password declared
    `{ "envSecret" }` is typed by browser-driver's `fill_secret.js`, as in a test run. A
    captcha or OTP is handed to you.
  - **Creating missing data** needs one consent on the exact list, and only on an environment
    marked `"nonProduction": true`. The server enforces this and names the field when it
    refuses.
  - **Cases:** a preview of four checks per endpoint (happy path, not found, no token, missing
    required field). One approval writes the catalog and the suite, never over an existing
    file. The captured token goes only to `test/.auth/api-tokens/` (0600); the collected values
    to `.agentex/cache/api-data/` (both gitignored).
- **A local suite editor: `/test-endpoints --edit`.** Every suite under
  `integration/api_test_suites/`, with a source badge per value (UI · Project · Auto ·
  Placeholder · Manual), Needs review / Failing / Skipped filters and an edit drawer.
  - Save never overwrites a change made on disk after the page loaded the file: it refuses
    and lists your unsaved edits. Unknown fields, review notes and case order are kept.
  - Run all / Run this case go through the same runner as `/test-endpoints`, with the same
    evidence in `executions/`.
  - The page answers only `127.0.0.1:<port>` / `localhost:<port>` (no DNS rebinding).
- **Generated write cases are enabled one at a time.** Each POST/PUT/PATCH/DELETE case stays
  skipped until you review it (what it creates or changes, the values it sends, the
  environment) or flip its Skip toggle in the editor; a request to strip the skip lines in
  bulk is declined.
- **Runner gaps closed (backward compatible).**
  - `run_api.js`: `--no-auth`, `--expect-contains`, `--omit`, typed `$param` body nodes,
    `auth.tokenStore` (BLOCKED `token-missing` / `token-expired`, never a 401 FAIL), an `ms`
    timing, and every credential value it sent redacted from logs and output.
  - `run_suite.js`: case `auth: "none"`, `omit`, `expect.contains` and `sources` (a value still
    a placeholder is BLOCKED "needs a real value" and never sent). Also `--suite <file>` and
    `--case <n>` subset runs, and a `suite-result.json` in every run folder.
  - Existing suites run unchanged; a legacy-suite snapshot test guards it.
### Changed
- **Every temp, probe, dump or intermediate file goes under `.agentex/scratch/`.** Tracker
  `--out`/`--spec`/text files (`.agentex/scratch/tracker/`), the QA watchlist helper's files
  (`qa-records/`), bug and annotation specs (`bugs/<run>/`), a staged Swagger definition
  (`swagger/`), optimize-login's script and failure dumps (`login/`) and define-flow's running
  draft (`define-flow/`, was `.playwright-cli/define-flow-draft.md`). Mobile screenshots and
  the Appium log are evidence under the run's `SESSION_DIR`. optimize-login's per-application
  lessons go to `knowledge/gotchas.md`. Shared reference: `references/project-layout.md`.
- **Azure DevOps comments are supported** by `tracker.js comment` (the comments API;
  previously refused upfront), and an ADO `search` whose WIQL names no project is now
  scoped to the configured project.
- **`testplan.js` refuses `--execute` under `AGENTEX_CI=1` before any read** (exit 2,
  `ci-mode`), as bug filing does — previously it read first and failed inside the write
  plan with exit 1.
- **The tracker work-item CLI moved to the plugin root: `scripts/tracker.js`** (was
  `skills/tracker-ops/scripts/workitem.js`; no shim at the old path). It is now the
  plugin's one tracker CLI that every skill calls as
  `${CLAUDE_PLUGIN_ROOT}/scripts/tracker.js`; `tracker-ops` is a SKILL.md-only skill.
  Subcommands, flags, output and exit codes are unchanged apart from the script name in
  the usage text — pinned by a golden suite recorded from the 0.23.0 script before the
  move.
- **The CI settings template works on Windows runners as shipped.** `ci-settings.json` now carries
  a `PowerShell(...)` twin for every `Bash(...)` rule, allow and deny alike, plus PowerShell's own
  spellings of the denied verbs (`rm`, `del`, `rd`, `Invoke-WebRequest`, `iwr`, `Invoke-RestMethod`,
  `irm`), so a Windows runner gets nothing a Linux runner is denied. The template no longer warns
  at startup: the retired `MultiEdit` rule and the `Write` / `NotebookEdit` path rules (never
  consulted; `Edit(path)` rules cover every file-editing tool) are gone, with no permission change. `docs/ci-quality-gate.md` says local trials must export `envSecret` names into the
  process environment, since a `.env` alone never reaches the headless session.
- **A CI BLOCKED that left no verdict now says why.** Before, the verdict said only
  `no-verdict`, and the gate spent up to 4 sessions and 90 s of pauses on it. Now
  `ci_gate.js` reads the session's own result and names the cause on the reason, plus one
  stderr line with the fix. A runner with no Claude auth gives `session-error` with
  `cause: "not-authenticated"`; set `ANTHROPIC_API_KEY` on the gate step. A tool the CI
  settings denied gives `no-verdict` with `cause: "tool-denied"` and `tools` (names only, never
  the tool's input); allow it in `ci-settings.json`. Neither is retried (`retryable: false`),
  so the run stops after one session. Anything else stays `no-verdict` with
  `cause: "unknown"` and is retried as before. A verdict file the session did write always
  wins. The new fields are optional and additive to verdict contract v1 (no `schemaVersion`
  bump); `docs/ci-quality-gate.md` documents them and the no-retry cases.
- **Maintainer tooling: changelog fragments and file-level eval selection.** Nothing here
  reaches a consumer.
  - A feature now adds `changelog.d/<slug>.md` instead of editing `CHANGELOG.md`, so merges
    into a moving `main` stop conflicting there. `node scripts/dev/changelog.js --check`
    validates the fragments; `--assemble <X.Y.Z>` folds them (and any `[Unreleased]` section)
    into the release section at release time. `changelog.d` is excluded from every host build
    and inert in the release-gate plan.
  - `scripts/dev/affected.js`: an `evals/coverage.json` pattern that names a folder no longer
    matches a changed script (a `.js` outside `*.test.js`), directly or through a file that
    requires it, so a script edit in a skill stops selecting every eval of that skill. A
    pattern naming a file still matches it; prompts, references and data keep matching folder
    patterns.
### Fixed
- **A failed login that re-renders the password no longer leaks it to a snapshot.** After
  `--submit`, `fill_secret.js` now clears every input and textarea on the page the browser
  ends up on whose value equals the secret, not only the fields it filled itself, and counts
  them in `scrubbed`. The suite wizard's plain-string login (`browser_bridge.js fill-secret`)
  does the same. The suite wizard's login step says a snapshot is safe only after this scrub.
- **A failure note in the suite wizard survives a late `ended`.** A run marked `failed` stays
  failed; the wizard text now says to post `failed` on failure and `ended` only on success.
- **The editor's case drawer no longer shows the word `null`** under the message check and
  after "Last run".
- **Studio runs are named like every other run.** `executions/execu_<local time>` — the same
  `YYYY-MM-DD_HH-MM-SS` as `/test-endpoints`, in local time; before, they were
  named in UTC and sorted out of order next to other runs. A test pins the two formats together.
- **The Save-conflict banner hides after Reload.**
- **`result.md` of a run started by "Approve and run" says "run from the suite wizard"**
  instead of "run from the editor".

### Maintainers
- `scripts/lint_plugin.js` checks the plugin repo itself: frontmatter integrity, referenced
  plugin paths, `plugin.json` vs the README badge, `process.env` reads vs `.env.example`, secret
  shapes, and an optional gitignored org-term denylist. plugin-tester's structural check runs it.
- `scripts/dev/affected.js` picks the script tests and evals a change can affect;
  `evals/coverage.json` maps every eval case to the paths it exercises.
- `scripts/scratch-wording.test.js` fails the build when a skill, reference, command or agent
  names a temp location other than `.agentex/scratch/` (an OS temp dir, `$TMP`, a bare
  relative intermediate file, `.agentex/cache/` as scratch) or omits the link to
  `references/project-layout.md`. The layout contract is data in `scripts/lib/layout.js`: a
  later feature appends one `ROUTES` entry and every pristine block picks it up.

## [0.26.0] — 2026-10-22
### Added
- **A password-gated login can pass in CI.** Until now, every way to type an
  `{ "envSecret": "NAME" }` value into a browser field leaked it into a command line or tool
  output, so a headless run refused them all and ended BLOCKED `captcha-or-otp`. The new
  `skills/browser-driver/scripts/fill_secret.js` reads the value itself (process env, then
  `.env`) and types it into the run's playwright-cli session. The value goes through a 0600
  temp file outside the project that is removed in `finally`. The child's output is never
  relayed, because playwright-cli echoes the code it ran. Only names declared as `envSecret` in
  the active environment or `config/project.json` are fillable. Segmented OTP boxes take one
  call, one `--target` per box. `--submit` / `--submit-target` submit in the same call and then
  clear every field the script filled on that page: a playwright-cli snapshot shows input
  values in clear text, password fields included, and every action writes one to
  `.playwright-cli/`. One JSON line, exit `0` / `2`. It never issues a verdict. The rule lines
  in browser-driver, qa-executor, test-execution and define-flow make it the only way to type a
  secret, in every mode. `docs/ci-quality-gate.md` documents the path end to end. Covered by
  `fill_secret.test.js` (32, including a sentinel sweep of argv, stdout/stderr and every file
  left behind, and a pin that the shipped CI settings allow the call) and the new
  `discipline-secret-fill-via-script` eval.
- **`write_verdict.js` run reason `secret-unavailable`.** A missing or empty variable at fill
  time is a named BLOCKED (exit 2), no longer reported as `captcha-or-otp`. This is additive to
  verdict contract v1. `captcha-or-otp` now means a real captcha or an OTP nobody can supply.

### Changed
- `import_swagger.js` now runs on the shared `swagger_model.js`. Its output is byte-identical
  (golden tests over fifteen specs).
- **CI preflight reports where each secret comes from.** `checks.secrets.sources` gives
  `process-env` or `dotenv` per name. Names found only in `.env` get one stderr note: that works
  for a local trial, but a CI runner has no `.env`. The note never gates. An empty or
  whitespace-only value now counts as missing (`preflight-secrets`, listed under `empty`).
  Before, it passed preflight.
- **`settings.example.json` no longer warns at startup.** The `Write`, `MultiEdit` and
  `NotebookEdit` path rules are gone: Claude Code consults only `Edit(path)` rules for file edits,
  and `Edit(./src/**)` already covers every file-editing tool, so protection is unchanged.

### Fixed
- **CI preflight no longer fails on a fresh project that does not use Figma.** The scaffold's
  `figma` block (empty `fileKey`, token `{ "envSecret": "FIGMA_TOKEN" }`) counted as a required
  secret, so every new project's first CI run ended `preflight-secrets`. With no `fileKey`,
  Figma is not configured and its token is not required.
- The CI gate closes the headless session's stdin, so each attempt no longer waits 3 seconds
  for piped input.

## [0.25.0] — 2026-10-22
### Added
- **A consumer project can go into git without leaking a secret.** New `scripts/secret_scan.js`
  checks a consumer project for its *own* secret values — every `.env` key plus every
  `{ "envSecret": "NAME" }` the config references — in the files git tracks (`--tracked`) or in
  exactly the content staged for the next commit (`--staged`). It also catches the structural
  leaks nothing noticed before: a `.env` that is tracked or staged, and a credential pasted into a
  git remote URL (reported by remote name only, never the URL). One JSON line, exit `0` / `1` /
  `2`, and it never prints a value — not in the result, not in a finding. A plain-string password
  in `environments/*.json` or a pasted value in an `integration/*.json` `*Env` field is a warning
  with the `{ "envSecret": "NAME" }` fix, never a block (the config contract still allows throwaway
  test credentials). Short values — a 6-digit test password — are matched only as a whole token
  right after a password label (English or Arabic, through direction marks, NBSP, tatweel and
  markdown) or under a password key in JSON, never as a raw substring: on the pilot project a raw
  substring match gave 65 false hits while 11 real copies went unreported. Non-secret keys that live
  in `.env` by convention — the legacy config keys, the ADO fallbacks, `JIRA_EMAIL`, and the
  `<NAME>_BASE_URL` that `/import-swagger` tells you to put there — are named as not value-checked
  instead of refusing commits. No `.env` on the machine → a loud `value check skipped`, not a
  block.
  Binary and over-1 MiB files are skipped and counted. Covered by `secret_scan.test.js` (39),
  `secret_scan_core.test.js` (29) and `git_plumbing.test.js` (13), each with a sentinel test that
  no secret value reaches stdout or stderr.
- **An opt-in pre-commit hook runs the scan on every commit.** `/init-test` offers it as a new
  step 6 and installs it only on an explicit yes; `/update-agentex` offers it while it is absent
  and installs it only under `--install-pre-commit-hook` — handled before the "already up to date"
  fast path, so a stamped project gets the offer too. The hook refuses a commit only for a real
  leak (`LEAK` → nothing committed); warnings print and the commit proceeds. It is static POSIX
  `sh`, finds the newest installed plugin version at commit time (so it survives plugin updates),
  and fails *open* loudly — plugin gone, Node missing, scan error → the commit proceeds with an
  `UNSCANNED` line, never a silent pass. An existing hook is never overwritten, a repo-local
  `core.hooksPath` is honoured, and a machine-wide one is refused with a pointer to the docs.
  Turning it off is deleting one file. Covered by `precommit_hook.test.js` (27), including real
  commits in throwaway repos.
- **"Putting your project in git" docs page.** `docs/putting-your-project-in-git.md`: what to
  commit and what stays local (a table including the new scratch folder), why `executions/` is not
  ignored by default, setting a remote with no token in the URL, the scan and the hook, every
  finding and its fix — and that a secret already in history or on a remote must be rotated.
  Linked from `docs/getting-started.md` and the docs index.
### Changed
- **Agents stop littering the project with scratch files.** Test-design and task-estimation told
  the agent to write intermediate files to an undefined `$TMP`, so agents improvised — the pilot
  project removed 80+ `.tmp-*` / `.scratch_*` files from its root in one cleanup commit. Both skills
  and their scripts now write only to `.agentex/scratch/`, which the scaffold gitignores — one
  narrow line, never `.agentex/` or `.claude/` wholesale (`version.json`, `test-template.md` and
  `qa-watchlist/` stay committed). `/update-agentex` appends the line to existing projects; existing
  lines are never touched.
- **The wizard's shared test password is a secret.** Its hint used to say "written as-is … (not a
  real secret)", contradicting the envSecret policy. A typed value now goes to `.env` under
  `DEFAULT_PASSWORD` and the environment file refers to it as `{ "envSecret": "DEFAULT_PASSWORD" }`;
  left blank, no `defaults.password` key is written (it used to write the `Test@1234`
  placeholder). The hint is fixed in `scripts/wizard/engine.js`, `ui.html` and
  `templates/config/project.json`; no template ships a password value. Existing projects are never
  rewritten: a plain on-disk password is shown, kept byte-identical on save, and flagged with how to
  move it to `.env` — a frozen legacy field definition closes the path where `m11`'s backfill
  would have deleted it on save. `docs/configuration.md` describes `defaults.password` as a secret
  field.

## [0.24.0] — 2026-10-19
### Added
- **One plugin branch per host, generated from `main`.** `main` stays the only source,
  written the Claude Code way; `.github/workflows/hosts.yml` rebuilds a branch per host on
  every push to `main`, driven by `hosts/<host>/host.json` and `scripts/hosts/build_host.js`:
  - **`store`** (Claude plugin directory): `main` minus development-only paths (`evals/`,
    `*.test.js`, test golden fixtures, `.github/`, `.gitattributes`, `hosts/`,
    `scripts/hosts/`), which keeps it under the directory's 512-file review limit and free of
    a root `.gitattributes`, whose eol rewriting stops directory validation. `main` keeps its
    LF pinning and evals.
  - **`copilot`** (GitHub Copilot CLI and VS Code), **`devin`** (Devin, formerly Windsurf) and
    **`codex`** (OpenAI Codex): converted from the Claude layout — `${CLAUDE_PLUGIN_ROOT}`
    becomes an `<agentex-root>` placeholder explained under each skill's frontmatter, commands
    become user-invoked skills where the host has no plugin commands (with `/command` mentions
    rewritten to the host's syntax), agent definitions move to `references/agents/` on Codex,
    and `AskUserQuestion` is renamed to each host's ask tool. The `copilot` and `codex`
    branches are their own marketplaces, so testers install them straight from this repo
    (`docs/contributing/host-branches.md`). Not yet certified on the live hosts or submitted
    to their stores.

  Every build runs the host's guards first (skill manifests and the 1024-character
  description limit, leftover Claude-only text, banned paths, file limits, the manifest) and
  publishes nothing when one fails. Builds only fast-forward their branch and make no commit
  when nothing changed; they refuse a branch head the builder didn't make (a hand edit is
  never overwritten) and a source older than the last build's (no rollback from a re-run).
  The first build of a new plugin version tags `<host>-v<version>` for stores that pin a tag
  or sha. How to write `main` so every host builds: `docs/contributing/host-branches.md`.
  Covered by `scripts/hosts/{transforms,guards,build_host}.test.js`, including a check that
  every host builds cleanly from the repo's HEAD. Thanks to @mabdel130, whose PR #30 surfaced
  the `.gitattributes` validation failure.
- **`endpoint-testing` skill** — standalone API test run over cataloged endpoints ("api-tests"),
  independent of any browser test spec (the "Standalone API tests" row flips from planned to
  available). New `integration/api_test_suites/**/*_suite.json` case files reference a sibling
  `*_api.json` catalog's entries by name and supply the concrete params/expected result a
  standalone run needs — one entry can have multiple cases (happy path, not-found, …). Every
  enabled case in every suite file runs every time — there's no scope/tag selection. A case
  carrying `"skip": "<reason>"` is reported BLOCKED with that reason and never sent, and a case
  with no `expect` is BLOCKED rather than passed on whatever status comes back.
- `run_suite.js` — deterministic runner that shells out to `api-integration`'s `run_api.js`
  per case (never duplicates its catalog/auth/assertion logic), aggregating one
  PASS/FAIL/BLOCKED summary. `--env <name>` is passed to every call, and per-case logs are
  named `<suite>__<n>-<case>.log` so two cases never share one.
- `agents/api-executor.md` — subagent (sibling to `qa-executor`) that runs the full set of
  api-tests in one call and returns a consolidated defect report, keeping per-case logs out of
  the orchestrator's context.
- `/test-endpoints` command — entrypoint for the standalone flow; scaffolds
  `integration/api_test_suites/sample_suite.json` on first run.
- **`swagger-import` skill** — generates a catalog + suite, co-located under
  `integration/api_test_suites/<service>/<service>_api.json` /
  `.../<service>_suite.json`, from a Swagger 2.0 / OpenAPI 3.x JSON document (local file,
  URL, or a SwaggerHub-hosted spec via the Swagger MCP connector), via `import_swagger.js`
  and the `/import-swagger <source> [--name <service>]` command. Picks one supported auth
  scheme per catalog file (`bearer` > `apiKey` header > `basic`, whatever the declaration
  order), flags unsupported schemes (oauth2/openIdConnect) and every generated best-effort
  value (inferred params, request bodies, an invented `200`, dropped non-JSON bodies, "not
  found" placeholders) for manual review — in a `review` array on each generated request and
  case, not only on stdout. Generated write cases (anything but GET/HEAD) are written disabled
  with a `skip` line, so an import never sends a DELETE/PUT/POST/PATCH until a person enables
  it. Env-var names carry the service prefix (`PET_STORE_BASE_URL`, …; a service named `api`
  gets `API_SERVICE_`), never the project's own `API_`, and secrets go in the project's `.env`.
  Duplicate operation names get `-2`, `-3`; a spec URL that answers non-2xx is BLOCKED.
  Internal `$ref`s resolve recursively (external and circular ones are flagged), request
  bodies are built as real nested objects, a relative `servers[].url` resolves against the
  fetched origin, enum params take their first value and date formats an ISO placeholder —
  verified against the live Petstore v2 and v3 demos. Never overwrites an existing
  catalog/suite file. JSON-only input (no YAML parser); Postman import
  and response-schema/contract validation are explicitly out of scope.
- `run_api.js`: catalog lookup is recursive under `--catalog` (default `./integration`), so
  both hand-written flat catalogs and `swagger-import`'s nested
  `integration/api_test_suites/<service>/` catalogs resolve by their internal `"name"`
  regardless of location; two catalogs sharing one `"name"` are BLOCKED with both files
  listed, and `node_modules/` and dot-directories are skipped. Two additive extensions for
  imported entries: `auth.type: "apiKey"` (custom header auth) and an optional `query: [...]`
  list naming the params sent as query string. A declared param used nowhere in the path or
  body falls back to the query string (previously silently dropped); a param used in the body
  stays out of the URL. The active environment's `api` block (base URL and token) now applies,
  for a catalog without a `target`, only when its `baseUrl` is absent or exactly
  `${API_BASE_URL}` — a catalog that declares its own host keeps its own host and auth, so an
  imported service never receives the project's token. A `baseUrl` such as
  `${API_BASE_URL}/v2` now resolves itself instead of being replaced by the environment's base
  URL, which used to drop the `/v2`.
- **Mobile testing** — a new `mobile-testing` skill automates native Android/iOS apps through
  a real [Appium](https://appium.io/docs/en/latest/) session, mirroring the existing
  test-execution flow: sequential (human-in-the-loop) or parallel (autonomous, one
  `mobile-qa-executor` subagent per spec file, per device/emulator).
- `/execute-mobile-test` command, `agents/mobile-qa-executor.md` subagent, and bundled starter
  specs in `test/mobile-suite1/`. The specs declare `Drivers: mobile`; `/execute-test` and the
  CI gate BLOCK a mobile spec ("mobile specs run via /execute-mobile-test") instead of running
  it in a browser. Every session sets `appium:noReset: true`, so a run never wipes app data; a
  reset needs explicit approval.
- Two ways to drive an Appium session, documented in
  `skills/mobile-testing/references/`: raw W3C WebDriver REST via `curl`
  (`appium-server-cli.md`, no extra dependency) or the bundled `webdriverio`-based
  `scripts/appium_client.js` wrapper (`appium-client-wrapper.md`, requires the project's own
  `webdriverio` devDependency). Typed secrets come from `send-keys --text-env NAME`
  (environment, then `.env`) and never reach stdout; an unreachable server or dead session is
  BLOCKED as infrastructure, not FAIL.
- `skills/mobile-testing/scripts/preflight.js` / `init_run.js` / `merge_run.js` — the same
  deterministic orchestration pattern as `test-execution`'s scripts, adapted for
  `mobile-sessions/`.
- Optional `mobile` block in `environments/<env>.json` (`platformName`, `automationName`,
  `app`/`appPackage`+`appActivity`/`bundleId`, `deviceName`, `platformVersion`, `udid`) —
  opt-in (the scaffolded `qc.json` carries none), browser-only projects are unaffected.
  Documented in `docs/configuration.md`.
- `docs/mobile-testing.md` and `docs/contributing/adding-a-capability.md` — the latter is a new
  contributing guide for additions bigger than one skill (its own subagent/command/docs page),
  using this mobile-testing addition as the worked example.
- `settings.example.json` — `appium` version/server/driver-list and read-only `adb`/`xcrun
  simctl` commands pre-approved; `appium driver|plugin install`, `xcrun simctl spawn`,
  `adb logcat -c` and destructive device actions (`adb uninstall`, `adb reboot`,
  `xcrun simctl erase`, …) prompt instead, matching the existing `az` destructive-action pattern. The same boundary is stated
  explicitly in `skills/mobile-testing/SKILL.md` and `agents/mobile-qa-executor.md` — a run's
  device footprint never goes beyond installing/launching/exercising/closing the app under test.

- **Configurable task estimation.** `config/estimation.json` (committed, user-owned) defines the
  `[Testing]` tasks (names, count, order, min/max hours, enabled) and the rating factors. The
  first estimation run proposes it from the Original Estimates of the team's last 2 closed
  sprints (ADO and Jira), asks about abnormal values on the same approval screen, and writes it
  only on approval and never over an existing file. With no usable history, labelled starter
  defaults (about 3–5 h per story). Hours = a 0–4 factor rating score placed within each task's
  range. An invalid file stops the run naming the problem. Covered by
  `scripts/lib/estimation_config.test.js`, `skills/task-estimation/scripts/estimation/*.test.js`,
  `create-tasks.estimation.test.js`, adapter, conformance and upgrade-path tests, and four new
  `discipline-estimation-*` evals.
- `/estimate-sprint` command.

### Changed
- **`test-design`'s description is under 1024 characters** (it was 1122). The Agent Skills
  limit that Copilot, Devin and Codex enforce; the mechanics clause and a bullet that repeated
  the opening sentence went, the trigger phrases stayed.
- `docs/getting-started.md` and `docs/contributing/architecture.md` updated to reflect the new
  mobile-testing capability (no longer describe `qa-executor` as the only subagent).
- **Bug screenshots are attached annotated.** `bug-report-azure` now uploads, ahead of each
  raw screenshot, a copy with a red box and label on the defect (optionally a green one on
  something correct) and a one-line summary banner above it, drawn by the new
  `skills/bug-report-azure/scripts/annotate-image.js` through the project's playwright-cli.
  The raw capture is still attached beside it, since the overlay can hide what is under it.
  Both files, and the text the copy adds, are what the one approval lists and uploads, on
  Azure DevOps and Jira alike; `create-bug.js` is unchanged. Without playwright-cli, or when a box is still off after
  two fixes, the raw screenshot is attached and the consolidated screen says why —
  annotation never blocks a filing or adds a question. A box that overhangs the image edge is
  clipped to its visible part, and one wholly outside is refused. Covered by
  `skills/bug-report-azure/scripts/annotate-image.test.js`.
- **The extent report opens with the run's verdict.** On a `schemaVersion: 2` run summary,
  `make_html_report.js` now renders a PASSED / FAILED / BLOCKED banner computed by the CI
  gate's own mapping and policy (`write_verdict.js` `computeVerdict` + `resolvePolicy`, now
  exported), so the dashboard can never read PASSED while the gate says FAIL on the same
  counts; `verdict.json` stays authoritative, since run-level reasons (needs-user, timeout, …)
  never reach the report. Under it, one line names every non-zero failed / blocked / view
  mismatch / warning / flaky / not-run count, beside a pass rate of (Passed + Flaky) ÷
  (Passed + Flaky + Failed). Each test-case card gains a step-count chip (steps · pass ·
  issues) after its pill and duration, an **Issues only** checkbox hides passed and N/A
  cards, and print styles switch to a light palette with every card expanded. The legacy
  (no `schemaVersion`) output is byte-identical, and the release-gate name→pill window is
  untouched. Covered by six new cases in `make_html_report.test.js`.
- `/estimate-story` and the task-estimation skill use the file; the fixed five-task template and
  the Simple/Medium/Heavy hours table are gone.
- **A hand-written API catalog on its own base-URL variable no longer follows the environment.**
  Through 0.23.0 the active environment's `api` block replaced every catalog's base URL and
  auth; a catalog with no `target` whose `baseUrl` uses a variable other than `${API_BASE_URL}`
  now calls that URL with its own `auth`. Add `"target": "environment"` to keep the old routing.

### Fixed
- **An empty secret in `.env` no longer reads as the next line.** The shared `.env` reader
  (`scripts/lib/project_config.js`) and `ask-kb`'s copy matched `KEY=` across a line break,
  so an empty `API_TOKEN=` returned the following line — often another secret — and a step
  that should have been BLOCKED sent it as auth. `.env` is now parsed one line at a time
  (`export` prefixes, quotes and CRLF line endings handled), and an empty value reads as
  unset. The wizard updates `export KEY=` and indented lines in place, and the release
  gate's wizard check uses the same parser.
- **`api:` steps read catalog secrets from `.env`.** `run_api.js` resolved a catalog's own
  env-var names (`${API_BASE_URL}` in `baseUrl`, `auth.tokenEnv`, `auth.userEnv` /
  `passEnv`) from the shell environment only, so a token kept in `.env`, the documented home
  for secrets, left the step BLOCKED with "not set". These names now resolve like every other
  secret, from the environment and then `.env`, and the BLOCKED reason names both places.
  The curl fallback in `references/api-requests.md` loads `.env` the same way. Covered by
  three new cases in `run_api.test.js`. Thanks to @MarwahZain, whose PR #9 flagged the
  inconsistent `API_TOKEN` handling (closed with credit, not merged).
- **An imported API catalog calls its own service.** `run_api.js` let the active environment's
  `api` block win over every catalog, its token replacing any catalog auth as
  `Authorization: Bearer` — right for the project's own hand-written catalogs, wrong for one
  `swagger-import` generated for a different service, whose `${<NAME>_BASE_URL}` and
  `apiKey`/`basic`/`bearer` auth were silently replaced. Found twice: by the 2026-10-10
  post-merge review of the API-suites contribution, and live in the release gate, where a
  wizard-configured project's `/import-swagger` petstore → `/test-endpoints` run went 0/3, every
  case a 404 from the project's API host, and a plain `/init-test` project sent the same calls
  to the sample environment's host after demanding its `API_TOKEN`. One rule now decides, an
  explicit `target` first: `"catalog"` uses the catalog's own `baseUrl` refs (environment, then
  `.env`) and its own `auth`, and the environment's `api` block is ignored for it — base URL and
  token both; `"environment"` uses the environment's `api` block whatever the `baseUrl` says —
  the override for a hand-written catalog whose base URL is another variable but should still
  follow `--env`; with no `target`, the environment applies only to a `baseUrl` that is
  absent/empty or exactly `${API_BASE_URL}`, and any other keeps its own base URL and auth. Any
  other `target` value is `BLOCKED` (exit 2) naming the catalog, the field and the allowed
  values, before a single request; an unknown `--env`, or an unset ref in a catalog's own base
  URL, stays `BLOCKED` with no fallback to the environment's host. `import_swagger.js` writes
  `"target": "catalog"` into every catalog it generates, and the gate's three cases pass 3/3
  with the environment untouched. `run_suite.js` also called `run_api.js` without `--env`, so a
  suite could never pick a named environment; `/test-endpoints --env <name>` now reaches every
  case through `api-executor`'s new optional `ENVIRONMENT` input (empty → no flag, the default
  environment as before). And `swagger-import` told users to export tokens "in your shell,
  never in `.env`", the opposite of the project's rule and of the root `.env.example` — its
  `SKILL.md`, `swagger-mapping.md`, `/import-swagger`, endpoint-testing's `suite-format.md` and
  the `envVarsToSet` placeholders (`<set in .env>`) now keep every value in `.env`. Covered by
  fifteen target cases in `run_api.test.js` (the four-way rule matrix, an unknown `--env` in
  every cell, catalog `apiKey`/`bearer`/`basic` auth, unset refs, an unknown `target`), two in
  `import_swagger.test.js` and four `--env` cases in `run_suite.test.js`.
- **The Azure DevOps PAT is scrubbed from every tracker error.** A provider, proxy or network
  layer that echoes request material back could carry the token into a `TrackerError`, and
  from there into a script's JSON output. The ADO adapter now replaces it in every form it
  travels in (the `Basic` header, its base64 payload, the raw value, URL-encoded and
  JSON-escaped) in the error's URL, server message and body, nested values of a JSON error
  body included. The fetch-failure, unreadable-body (now wrapped instead of surfacing a raw
  stream error) and non-2xx paths are covered; successful responses are returned untouched.
  Covered by six new cases in `ado.test.js`.
- **ADO requests are sent only for canonical work-item IDs.** Every adapter call that sends a
  request refuses, with exit 2 and before anything is sent, a work-item, plan, suite, run,
  test-case or relation-target id that is not a plain positive decimal (no leading zero,
  whitespace, `#`, sign, exponent or non-ASCII digits), so an id cannot carry a path or query
  into a URL. Dry runs check no id: `testplan.js fail --bug NEW` (or `<bugId>`, `new-bug-id`),
  which the bug flow plans before the Bug exists, works exactly as before. An `azure.org` /
  `AZURE_URL` carrying credentials, a query string or a fragment is refused at config time,
  without echoing the value. Covered in `ado.test.js` and `testplan.test.js`.
- **Bug attachments upload exactly the bytes that passed the structural check.**
  `create-bug.js` read each screenshot twice, once to check it and once to upload it, so a
  file changed on disk in between reached the board unchecked. The check's buffer is now
  handed to `uploadAttachment` (new `opts.bytes`, ADO and Jira) and sent verbatim. This binds
  the execute run's own check; a screenshot replaced between the approved dry run and
  `--execute` is still re-checked structurally, not re-reviewed. Covered in
  `create-bug.test.js`, `ado.test.js` and `jira.test.js`.
- **The codex branch builds with the listing icon in place.** `.claude-plugin/icon.png` (#31)
  landed in a folder the codex host forbids (its manifest moves to `.codex-plugin/`), so every
  codex build failed its `forbiddenPaths` guard and `build_host.test.js` went red on `main`.
  `hosts/codex/host.json` now excludes the icon; the other hosts keep it.

### Credits
- The multi-host direction, and the host knowledge behind the Copilot and Codex branches
  (entry points, native subagent coordination, a certification checklist), came from
  community **PR #22** and its split into **#27/#28/#29** by @MohamedAbdella. The branches are
  generated from `main` instead of carrying host files on `main`, so no code was lifted; the
  ideas were.
- The extent report's verdict banner, pass rate, "Issues only" filter, per-card step counts
  and print styles were harvested from community **PR #6** by @YoussefAbdellah2023. Its
  parallel v2/v3 generator files were not adopted: they forked the pre-`schemaVersion: 2`
  renderer and lacked flaky / warning / view-mismatch statuses, timing, evidence and defects,
  so the ideas were rebuilt inside `make_html_report.js` instead. Closed with credit, not
  merged.
- Standalone API suites and Swagger/OpenAPI import were contributed by @MarwahZain in
  community **PR #10** (merged via #25), mobile testing through Appium by @mabdel130 in
  **PR #15** (merged via #24), and annotated bug screenshots by @MahmoudElSharkawy in
  **PR #20**. Post-merge review hardened all three before release; the changes are folded
  into the entries above.
- The ADO error-path PAT scrub, the work-item ID and `azure.org` checks and the attachment
  byte custody were harvested from community **PR #27** by @MohamedAbdella and rebuilt in
  house style. The ID check was narrowed to requests actually sent, because the PR's version
  also refused the dry-run stand-ins the bug flow plans with. Its bug-write receipts and
  ledger, approved-plan digest, update lock and migrate preflight, strict version stamps,
  `scaffold.js`/`init.js` changes and host-neutral execution-result contract were not
  adopted (regressions found in review, or no caller yet). Closed with credit, not merged.

## [0.23.0] — 2026-10-09
### Added
- **Jira Cloud tracker support — every tracker flow now runs on Azure DevOps OR Jira
  Cloud.** A second adapter behind the 0.20.0 tracker interface
  (`scripts/lib/tracker/adapters/jira.js` — Jira platform REST v3 over Node's built-in
  fetch, zero runtime npm deps, no CLI): JQL search through `POST /rest/api/3/search/jql`
  with adapter-owned `nextPageToken` pagination (the removed legacy `/search` endpoint is
  never called), field metadata from the per-issue-type createmeta routes normalized into
  the existing per-project field cache (`.agentex/cache/tracker-fields-jira.json` —
  additive beside the ADO file, `cache.js` untouched), rich text as Atlassian Document
  Format composed deterministically by the new `scripts/lib/tracker/adf.js` (write
  structured, read server-rendered HTML via `expand=renderedFields`), screenshot
  attachments as multipart via built-in `FormData`/`Blob`, adapter-owned JQL escaping with
  client-side exact-title dup filtering, and new capability-flagged ops — `transition`
  (fail-closed against the issue's REAL transitions), `addComment`, agile board/sprint
  reads — plus `adapter.webUrl(id)` exposed on both providers. Honest capability flags
  declare every gap: `testPlans`/`testRuns: false`, `relations.testedBy: false`,
  `validateOnly: false` (the createmeta cache carries pre-gate validation and the plan says
  `validateOnly: 'unsupported-on-jira'`), and `deleteWorkItem: false` — Jira Cloud's only
  issue delete is permanent and this plugin never performs permanent destroys. Credentials
  are `JIRA_EMAIL` + `JIRA_API_TOKEN` from `.env` (id.atlassian.com API token), sent only
  in the Authorization header — never printed, logged, or on a command line; the
  `AGENTEX_CI=1` mechanical write guard has exact parity with the ADO adapter's.
- **Tracker selection is now a setup-wizard question (asked once, never per-run, never a
  silent default):** `/init-test`'s first page asks *which work tracker does this project
  use* — Azure DevOps, Jira Cloud, or none — with no preselected default on fresh projects
  (existing configs prefill from their own provider block). Only the chosen provider's
  step is shown (wizard steps gained generic `when` gating) and only its block is written;
  a save carrying more than one provider block is rejected with the same fail-closed
  wording the runtime uses, and switching providers on an existing project announces the
  old block's removal explicitly before anything is saved (`.env` is never edited by a
  switch). `.env.example` gains keys-only `JIRA_EMAIL=` / `JIRA_API_TOKEN=` lines — fill
  only your tracker's.
- **The three tracker flows on Jira:** `/estimate-story` creates the same five `[Testing]`
  tasks per story as **sub-tasks** (parent inline, atomic) with hours mapped to Jira time
  tracking and the label `testing`; the current sprint resolves via
  `sprint in openSprints()` (several open sprints → blocked with the real names, one
  bundled ask, `jira.board` steers it permanently), the sub-task type is discovered from
  createmeta (several → asked once, pinned via `jira.subtaskType`), assignee emails
  resolve to accountIds at validation time, and Story Points come from the site's custom
  field by display-name discovery (`jira.storyPointsField` pins it — never guessed).
  `/design-test` informs the user upfront that **Jira has no native Test Case type** and
  asks what to create (the project's real issue types + document-only/skip — the spec's
  `artifactType`, never defaulted by the script; pinnable in `.agentex/test-template.md`'s
  Jira section); steps render as an ADF ordered action→expected list and non-sub-task
  artifacts link back to the story via a chosen issue link type as a separate ledgered
  write (no Tested-By exists). Bug filing inverts the write order around attachments —
  **create Bug → attach ×N → link story**, visible in the approved plan — with priority
  validated against the project's real names, a severity-like custom field used only when
  the project's Bug screen has one (absent → omitted and the screen says so), the
  bug→story link type read live and chosen explicitly (`Relates` recommended,
  `jira.bugLinkType` pins it), and the test-plan gap informed upfront (skip by default, or
  link an existing `/design-test` artifact — never a silent substitute). `testplan.js`
  refuses Jira configs upfront (exit 2, `testPlans:false`); `read-workitem.js` output is
  provider-neutral. The one-gate/ledger/fail-closed discipline is byte-identical to ADO,
  and existing ADO behavior is untouched.
- **`tracker-ops` — ad-hoc work-item operations behind one approval per write batch** (the
  backlog's "search, read, create, update, transition, comment on, and link work items"
  surface): a thin skill routing every one-off board ask ("move PROJ-12 to In Progress",
  "comment on bug 4711", "link X to Y") through one bundled script
  (`skills/tracker-ops/scripts/workitem.js` — show / search / create / update / transition /
  comment / link on whichever provider is configured; one JSON line, exit 0/1/2). Reads run
  freely; every write is a dry run by default returning the exact request plan, with
  `--execute` behind ONE approval per write batch. Capability flags answer unsupported ops
  upfront — and a `transition` ask on ADO routes to the honest equivalent, a `System.State`
  field update, stated to the user (never dressed up as a workflow transition). Honors the
  `AGENTEX_CI=1` write guard.
- **Evals:** four new behavioral cases, house pattern (prompt + graders + parseable
  footers, no live tracker) — `discipline-test-design-jira-artifact-ask` (the Q11 rule:
  inform + ask before any spec, pre-baked issue-type discovery fixture),
  `discipline-tracker-selection-fail-closed` (the Q12 rule: dual azure+jira config relays
  the fail-closed error, never a silent pick, never a config edit — fully offline),
  `trigger-tracker-ops`, and `discipline-tracker-ops-one-gate` (one approval per write
  batch, pre-baked dry-run plans) — registered in the eval baseline table. The three
  existing trigger evals whose skill descriptions were broadened for Jira
  (`trigger-task-estimation`, `trigger-test-design`, `trigger-bug-report-azure`) **must be
  re-run on the installed build at the release run** — recorded as dated notes in their
  baseline rows per the manual dated-row protocol (`claude plugin eval` is still early
  access); no result is claimed before that run.
- **Docs & surface:** new [`docs/jira.md`](./docs/jira.md) (setup walkthrough, token
  provenance, per-flow behavior, known-limitations table derived from the capability
  flags), `docs/configuration.md` jira/config + env rows, README feature-table and
  `plugin.json` now say "Azure DevOps or Jira Cloud", `docs/azure-devops.md` cross-links,
  the shared `references/tracker/jira-boards.md` reference (field ids, ADF, JQL gotchas,
  accountId, timetracking, link semantics, known limitations), and the three tracker
  skills' descriptions broadened so Jira phrasing triggers them (skill ids unchanged).

### Changed
- **Wrong Jira credentials no longer look like a missing issue.** Jira answers a wrong
  email/token pair anonymously, so every read came back "404 — does not exist or you do
  not have permission". On a 404 the adapter now checks `GET /myself` once; a 401 there
  is reported as a credentials error naming `JIRA_EMAIL` and `JIRA_API_TOKEN`. A real
  missing issue still reports 404. Found on a live Jira Cloud site.
- **Fresh scaffolds carry no tracker.** `templates/config/project.json` no longer
  pre-carries an `azure` placeholder block — a fresh scaffold has no tracker until the
  wizard's answer writes one, and the no-tracker runtime error now names both providers'
  keys and the wizard.
- **Jira project prerequisites are discovered at run time, with the fix.** A Kanban
  board (no sprints), a sprint that isn't started, and a project without a Bug type each
  block before any write, and the message says what to change on Jira.
  `/estimate-story --current-sprint` used to return an empty story list in the first
  case; it now blocks with `no-open-sprint` and offers `--ids`. Hours follow what Jira's
  API allows on the project: written with the create, written by one update right after
  it when only the edit screen carries Time tracking, or not written at all (each
  description says `Estimate: <n>h`, and the approval screen says so) when neither does. The how-to-enable steps live in `references/tracker/jira-boards.md` ("Project
  prerequisites") and `docs/jira.md` ("What your Jira project needs"). Found on a live
  Jira Cloud site.
- **The two-tracker error is current.** A config with both an `azure` and a `jira` block
  still fails closed, but the message no longer calls provider selection "not supported
  yet": it says a project uses one tracker and points at the `/init-test` tracker
  question.
- Task estimation's script now routes Azure DevOps and Jira through per-provider
  estimation strategies behind a fail-closed registry. The change is internal, and output
  is byte-identical on both trackers.

### Credits
- The Jira operation semantics and field mappings were harvested from community **PR #4** by @mabdel130 ([Testing] task → Sub-task with parent;
  `Activity=Testing` → label `testing`; `OriginalEstimate`/`RemainingWork` →
  `timetracking.originalEstimate`/`remainingEstimate`; Story Points as a site-specific
  custom field confirmed once per project, never guessed; the configurable bug→story link
  type; the `.agentex/test-template.md` Jira-section pin) and **PR #11** by @YoussefAbdellah2023 (verification
  that `parent` works only for sub-task types; the sub-task-with-text-steps artifact model
  offered by `/design-test`'s artifact ask). Their acli/CLI transport approach was not
  adopted (CLI dependency, no attachment upload, no custom-field writes) — no code was
  lifted; the semantics were. Both PRs were closed with credit, not merged.

## [0.22.1] — 2026-10-03
### Fixed
- **`/design-test` (and `bug-report-azure`'s create-case) add the new Test Case to its suite.**
  The suite add used `PATCH _apis/testplan/suiteentry/{suiteId}`, which ADO Services answers
  with HTTP 404. So every `testplan.js create-case --execute` created the Test Case and then
  failed at the add-to-suite step, leaving the case outside its suite. The ledger reported
  the failure. The add now uses `POST _apis/test/Plans/{plan}/suites/{suite}/testcases/{ids}`.
  It skips cases already in the suite, then re-reads the suite and fails the step if a
  requested case isn't there, so an HTTP 200 that adds nothing can't pass as success.
  Verified live against a throwaway suite.

## [0.22.0] — 2026-10-01
### Changed
- **`browser-testing` is split into `test-execution` (the orchestrator) and `browser-driver`
  (the browser driver).** `test-execution` runs the test (modes, environment, verdicts, Flake
  rules, reports, CI verdict) and routes each spec step to its driver: prose → browser-driver,
  `api:` → api-integration, `db:` → db-integration, `kb:` → ask-kb, `ui-check:` → ui-check.
  `/execute-test` and every existing spec behave as before: same checkpoints, same
  `executions/` tree, same session naming, same reports. The skill now leads with its rules and
  loads each mode's procedure only when that mode starts (~2,400 tokens, was ~5,000).
  `qa-executor` takes a new `DRIVERS` input.
- **CI pipelines: the gate's path moved** to `<plugin-root>/skills/test-execution/scripts/ci_gate.js`.
  The old `skills/browser-testing/scripts/ci_gate.js` still works as a forwarder that prints a
  deprecation warning; it will be removed in a later minor release. Update your pipeline line.
  If you pass `--settings …/browser-testing/templates/ci/ci-settings.json` explicitly, point it at
  `…/test-execution/templates/ci/ci-settings.json`.
### Added
- **API / DB-only specs run without a browser.** A spec declares `Drivers: api` (or `api, db`) in
  its header and then needs no browser, no `Target:`, and no `portalUrl`, locally and in CI.
  `spec_drivers.js` resolves a run's drivers. `ci_preflight.js` / `preflight.js` take `--needs`:
  playwright-cli, the browser binary and `portalUrl` gate only when a browser is needed; `api`
  probes the environment's `api.baseUrl`, and `db` gates on `sqlcmd`, so an API or DB outage is
  BLOCKED (exit 2), never exit 1. Specs without a `Drivers:` line resolve exactly as before.
  New eval: `discipline-api-only-run-no-browser`.
### Fixed
- **Parallel dispatch no longer relies on a queue that does not exist.** Executors go out in waves
  of at most 6. A spawn refused at the session's subagent limit is dispatched again, and a spec
  that never got dispatched is recorded `notRun` (incomplete), never silently dropped.
- **`qa-executor` reports BLOCKED.** It is now in the per-scenario outcome and the tally line
  (`<n> pass / <m> fail / <b> blocked, …`), so blocked scenarios reach the CI verdict's blocked
  count.
- **CI mode's verdict step runs at the end of MERGE.** The CI procedure named a REPORT phase that
  only sequential mode has.
- **`ci_gate.test.js` marketplace-layout case passes on macOS.** The temp dir sits behind the
  `/var` → `/private/var` symlink; the comparison now uses the real path.

## [0.21.2] — 2026-10-01
### Fixed
- **The Setup Wizard's save-gate jumps you to the problem instead of just naming it.** When
  `saveAndClose` finds a non-active environment that's missing its application URL or has no
  test user, it used to show a toast and tell you to go open the environments page yourself —
  easy to miss on a first pass through the wizard. It now switches straight to that environment
  and the exact unfinished step (environment URL or test users). The active environment's
  answers are safely captured first, so nothing you typed is lost by the jump.
### Changed
- **Nine more skills state their Role up front.** `api-integration`, `ask-kb`,
  `azure-integration`, `bug-report-azure`, `db-integration`, `optimize-login`,
  `task-estimation`, `test-design`, and `ui-check` now open with the same explicit
  scope-and-boundary statement already used by `browser-testing`, `define-flow`, and
  `extent-report`. No behavior change.

## [0.21.1] — 2026-08-28
### Fixed
- **`/update-agentex`'s plugin self-update pull actually pulls now.** Shipped in 0.21.0,
  `scripts/self_update.js` composed `claude plugin install <plugin>@<marketplace>` for
  the `pull` verb — and the CLI's `install` no-ops on an already-installed plugin: it
  printed "already installed" in ~2s, exited 0, and created no new versioned dir, so the
  filesystem post-condition correctly refused the result and EVERY real-world pull ended
  `pull-failed` — the feature degraded to inform-only (fail-closed held: no wrong success
  was ever possible). The pull now composes `claude plugin update <plugin>@<marketplace>`
  — the CLI's actual update verb, verified live 0.20.1 → 0.21.0 in ~16s, non-interactive,
  with the new versioned dir landing beside the old one. The post-condition that caught
  the defect, the exit codes (0/1/2), and the fail-closed order are all unchanged; the
  update-agentex discipline evals now name `claude plugin update` as the pull mechanism.
  Covered by the flipped pull-composition cases in `scripts/self_update.test.js`.
- **The self-update CLI calls no longer emit Node's `DEP0190` DeprecationWarning on
  Windows.** The win32 spawn passed an args array alongside `shell: true` (the deprecated
  form); `buildCliCall` now composes ONE cmd-quoted command string with an empty args
  array — contract untouched (one JSON line on stdout, stdin closed, hard timeouts, exit
  0/1/2, no `process.exit()`, POSIX plain args) — pinned by the new win32 spawn-shape
  tests in `scripts/self_update.test.js`, quoting included.

## [0.21.0] — 2026-08-28
### Added
- **CI quality gate — AgenTeX runs are now invokable from a consumer's CI/CD pipeline.**
  One bundled deterministic entry point, `skills/browser-testing/scripts/ci_gate.js`,
  runs the whole gate moment from the project root: a token-free CI preflight per
  attempt (`ci_preflight.js` — target reachability, environment resolution, secrets
  present by NAME, browser installed, plugin manifest; any failure exits 2 with a named
  `preflight-*` reason), a fresh headless session per attempt
  (`claude --bare -p "/agentex:execute-test ci …" --add-dir <plugin-root>
  --permission-mode dontAsk` with the shipped deny-by-default
  `templates/ci/ci-settings.json`; the `--add-dir` read grant on the self-resolved
  plugin root keeps the plugin's own references and scripts readable in every install
  layout — the settings allowlist reads only the consumer project), a per-attempt
  wall-clock
  budget (default 60 min — on expiry the session's process tree is killed and the
  partial report stays on disk), automatic retries for BLOCKED outcomes only (default 3;
  never on exit 0/1, and never for the `unstable` reason — the Flake doctrine's
  no-retry-to-clear-instability rule, one level up), and a fail-closed conclusion: a
  session that did not deterministically conclude is exit 2, never a wrong pass/fail.
  Exit codes are the contract: **0 pass (EXPECTED FAIL honored as pass), 1 real product
  defects, 2 environment/indeterminate** — under no input does an environment failure
  produce exit 1, pinned case by case in an adversarial test matrix.
- **A public, schemaVersion'd verdict JSON (contract v1)** — the plugin's first public
  machine contract: the gate's single stdout line, retained as
  `executions/execu_<ts>/verdict.json` (verdict, per-status counts in the established
  run vocabulary, duration, report path, named `blockedReasons`, retry visibility via
  `attempt`/`retries`/`attemptHistory`, scope, environment name, policy). Computed by
  the deterministic `write_verdict.js` (fixed mapping order; warnings fail the gate by
  default, consumer-relaxable; `flakyFailsGate` off by default), documented field by
  field with additive-evolution stability rules in `docs/ci-quality-gate.md` alongside
  the CI-agnostic recipe, advisory vs blocking modes, and the PM manual-approval step.
- **CI mode for `/execute-test`** (`ci` argument + the new
  `skills/browser-testing/references/ci-mode.md`): zero user interaction — NEEDS-USER
  ui-check items conclude BLOCKED with the precise question named, captcha/unobtainable
  OTP conclude BLOCKED `captcha-or-otp`, `extent-report.html` always generated, the
  verdict step runs at REPORT. Covered by three new discipline evals
  (`discipline-ci-no-interaction`, `discipline-ci-no-tracker-writes`,
  `discipline-ci-blocked-not-fail`).
- **Mechanical no-tracker-writes guarantee in CI:** the tracker adapter and
  `create-bug.js` refuse `execute:true` under `AGENTEX_CI=1` (exit 2, reason `ci-mode`);
  reads and dry-run descriptors are unaffected. Bug filing stays interactive-only.
- **Pipeline templates** under `skills/browser-testing/templates/ci/` — Azure Pipelines
  and GitHub Actions full stages (secrets by name, verdict surfaced in the pipeline UI,
  `executions/` published as the artifact — never `test/.auth/`, PM manual approval,
  advisory + blocking wiring) plus the headless `ci-settings.json`; all three pinned by
  genericness tests. Optional `ci` policy block in `config/project.json`
  (read-if-present, flags > config > defaults — no scaffold change, no migration).
- **`/update-agentex` now checks whether the plugin itself is stale — before any project
  migration.** New bundled script `scripts/self_update.js` (`check`/`pull` verbs, one JSON
  line, exit 0/1/2) derives the marketplace and plugin identity from its own install path
  (`plugins/cache/<marketplace>/<plugin>/<version>` — never hardcoded), refreshes the
  marketplace's local cache, and compares versions with the same shared semantics the
  stamp-newer abort uses (`compareVersions` extracted to `scripts/lib/version.js`, required
  by both `migrate.js` and `self_update.js`, so the two gates can never disagree). When a
  newer version exists, the command asks exactly ONE confirmation (installed vs. latest,
  `plugin@marketplace`, what a yes does) — never a silent pull, never inform-only. After a
  successful pull the command STOPS with the instruction to run `/reload-plugins --force`
  (or restart) and re-run `/update-agentex`, so the migration runs entirely on the new
  version; the pull is verified deterministically against the refreshed cache (fail
  closed). A check that cannot run (offline, cache missing, not a marketplace install —
  e.g. a dev clone) and a pull that fails after consent are reported loudly and the
  migration proceeds on the installed version. CLI invocations are non-interactive with
  hard timeouts (win32 `.cmd` shim handled), covered by sibling unit tests
  (`self_update.test.js`, `lib/version.test.js`) and 4 new discipline evals
  (`discipline-update-agentex-{one-gate-pull,stop-after-pull,loud-check-failure,loud-pull-failure}`).
- **Extent report enrichment — the persistent rich run record.** The JSON that feeds
  `extent-report.html` is now a retained artifact: `run-summary.json` (`schemaVersion: 2`,
  internal contract in `skills/extent-report/references/run-summary-schema.md`) persists at
  the run folder root next to the HTML in BOTH modes — the sequential orchestrator writes it
  itself at REPORT, parallel MERGE composes the identical file from executor reports; the
  temp-and-delete practice is gone and `report.md` links the JSON next to the HTML. Timing
  is finally captured (agent-recorded ISO timestamps): run start/end/duration and
  per-scenario durations are required, per-step optional — durations are **execution time**,
  not raw wall-clock (a sequential run pauses the clock across user waits;
  `startedAt`/`endedAt` stay wall-clock facts, so `endedAt − startedAt` may exceed
  `durationMs` there) — and qa-executor now returns started/ended/duration per scenario.
  `make_html_report.js` becomes a schemaVersion-gated
  dual-path renderer: a legacy-shape JSON (no `schemaVersion`) takes the untouched v1 code
  path and renders byte-identically to before, while v2 inputs additionally render the
  execution context (environment, target URL, login mode, run mode, run timing, tool-version
  chips, session→spec map), `naDescoped`/`notRun` stat cards, an after-pill per-scenario
  duration chip (card headers stay lean — the release-gate name→pill window is untouched by
  construction and pinned by a renderer test that calls `verifyReports` itself), a per-step
  Duration column when known, base64-embedded evidence thumbnails with click-to-expand
  (missing evidence renders a labeled placeholder, never a failure — the single HTML file
  displays every image on any machine, no external requests, no `file://`), ui-check
  baseline|actual pairs with the cached-baseline caveat verbatim, flaky attempt blocks,
  upstream-block causality, resolved NEEDS-USER records, API/DB/KB outcome summaries (never
  payloads), and a severity-bordered defects section. Secrets rule, strictest reading: both
  artifacts carry user handles only — `envSecret` target names and resolved values never
  appear in the JSON or the HTML. 11 new renderer tests (the existing 11 untouched and
  green) + 3 discipline evals (`discipline-run-summary-persists`,
  `discipline-run-timing-captured`, `discipline-report-secrets`).

### Fixed
- **Preflight no longer reports a working playwright-cli as broken on Windows + Node 24**
  (the CI gate's in-scope prerequisite — a false "broken" verdict is gate-closing with
  no human to override). The probe now judges by OUTPUT: a plausible version string plus
  the known benign libuv exit-crash signature (`UV_HANDLE_CLOSING`) reports
  `ok: true` with a `note: "version confirmed; known benign exit-crash on this stack"`;
  a genuinely missing/broken tool (no version output) still fails exactly as before.
  Contract unchanged (one JSON line, informational, exit 0); the playwright-cli
  reference's preflight guidance is aligned so the agent never re-runs the version
  command and re-concludes "broken" on its own.

## [0.20.1] — 2026-08-28
### Fixed
- **Wrong exit codes from the tracker CLIs on Windows/Node 24.** A correct read could
  exit 127 after printing valid JSON: force-exiting after fetch work trips a libuv
  assertion (`!(handle->flags & UV_HANDLE_CLOSING)`, src\win\async.c:94) on open undici
  handles, corrupting the exit code — the release gate observed it live on
  `create-cases.js story`. The five tracker CLIs (`create-cases.js`, `testplan.js`,
  `create-tasks.js`, `create-bug.js`, `read-workitem.js`) now print their one JSON line,
  set `process.exitCode`, and let the event loop drain — the `run_api.js` doctrine.
  Exit-code semantics (0/1/2) are unchanged, and each sibling test file structurally
  pins the pattern: the delivered script's source contains no `process.exit(`.

## [0.20.0] — 2026-08-27
### Added
- **A behavior-changing release must now prove itself as a consumer before it ships.** New
  maintainer-facing harness `scripts/release-gate/` — the mechanics under the release
  checklist's new Precondition 5 (E2E gate): `prepare.js` creates a genuinely fresh
  throwaway consumer project in the system temp dir (writes nothing into it — pre-seeded
  tracker keys are legacy signals that would send `init.js` down the migration branch;
  sentinel-vs-live mode auto-detected from the `EVAL_SENTINEL_PAT_` prefix, values never
  printed), `inject-env.js` copies the tracker env values into the throwaway `.env` only
  AFTER the wizard's `/api/done` — merge without clobbering wizard-written keys, fail
  closed like prepare,
  `verify-wizard.js` asserts every wizard answer landed in its documented home with secrets
  ONLY in `.env` — schema-driven from `scripts/wizard/schema.json`, so it cannot drift from
  the wizard, `verify-reports.js` requires `report.md` + `extent-report.html` to exist and
  reflect the run — every expected scenario's verdict adjacent to its name in each
  artifact's own vocabulary (caps `PASS`/`FAIL`/`BLOCKED` in report.md, the generator's
  `Passed`/`Failed`/`Blocked` pills in extent-report.html), fail-closed on any verdict
  outside that map, scenario names matched longest-first with word boundaries so a name
  that is a proper prefix of another can never borrow the longer card's verdict; the
  first live gate run caught its original single-vocabulary matcher failing all 8
  scenarios of a healthy extent-report.html, so its HTML tests now exercise the real
  `make_html_report.js` output instead of synthetic fixtures,
  `gate-ledger.js` keeps the teardown ledger (WritePlan-compatible entries
  plus `kind`/`type`/`disposition`, every `url` field stripped — ADO URLs embed the org),
  `teardown.js` settles every created id into a terminal disposition and finalizes a
  surviving ledger copy under `.claude/release-gate/runs/<ts>/` before the folder is
  removed, and `scan-secrets.js` greps every surviving artifact for the PAT (plus its
  base64 auth form) and the org/project values — compared in memory, never echoed. Exit
  codes carry the failure posture: 0 clean, 3 waivable (`undeletable-standard` Test Cases —
  ADO has no standard delete for test artifacts; always surfaced, never destroyed, never a
  destroy API call), 1 `FAIL` (any created id without a terminal disposition, or a secret
  in an artifact — the folder is then kept as evidence). The doctrine: every check that
  could produce a confident wrong `PASS` lives in deterministic, tested code, not in per-run
  agent reasoning — each script carries a sibling offline `*.test.js` (66 cases together).
- **The tracker adapter can now delete a work item — and only into the Recycle Bin.**
  `adapters/ado.js` gains `deleteWorkItem(id, {execute})`, backing the existing
  `deleteWorkItem: 'partial'` capability flag: `execute:false` returns the redacted DELETE
  descriptor and sends nothing, `execute:true` performs the standard (recoverable) delete.
  Permanent destroy is structurally impossible — no `destroy` option exists in the
  signature, and the id is validated to a positive integer before the URL is composed, so
  no input can put `destroy=true` on the route; the adapter tests assert exactly that.

- **Two flow scripts on the tracker layer** — estimation and test design get the same
  bundled-script mechanics bug filing got in 0.19.0, with zero new adapter surface:
  - `skills/task-estimation/scripts/create-tasks.js` — reads the current sprint's User
    Stories (WIQL `@CurrentIteration('[<project>]\<team>')`, `--team` as a run-only
    override) or named IDs, scans for existing `[Testing]` children, then validates a task
    spec fail-closed (story really is a User Story, iteration/area inherited fresh from
    the story — never trusted from the spec, `[Testing] ` title prefix, finite positive
    estimates, assignee never invented, `Activity=Testing` checked against the project's
    real field cache, one server-side `validateOnly` probe) and — only behind `--execute`
    — creates the tasks, one atomic create per task with the parent link inline (an
    unparented `[Testing]` task cannot exist), behind an exact per-write ledger.
  - `skills/test-design/scripts/create-cases.js` — reads a story for AC analysis, then
    validates a case spec fail-closed (duplicate-title check against the board that fails
    CLOSED when it cannot complete, in-spec title uniqueness, structured
    `{type, text, expected}` steps) and builds the `Microsoft.VSTS.TCM.Steps` XML itself
    (IDs from 2 incrementing by 1, escaping, the empty second `parameterizedString` — the
    quoting/8191-char command-line failure classes die in tested code); `--execute`
    creates one atomic Test Case per case with the `Microsoft.VSTS.Common.TestedBy-Reverse`
    link inline, so an unlinked or wrongly-linked case cannot exist. Same ledger.
  - Both: one JSON line, exit 0/1/2, dry-run default, offline sibling tests via the
    injected-fetch seam, PAT from `.env` into the Authorization header only.
- `references/tracker/ado-boards.md` — REST-flavored shared boards knowledge (field
  reference names, WIQL + the `@CurrentIteration` team-name gotcha, relation directions,
  the Test-Case no-delete constraint), replacing the az-flavored reference.
- **Two discipline evals** — `discipline-estimation-one-gate`,
  `discipline-test-design-one-gate` — one per flow's new consolidated-approval rule;
  recorded as authored, pending the release run on the installed build.

### Changed
- **`/estimate-story` and `/design-test` are one gate, fail-closed, and ledger-accounted —
  and no longer need the Azure CLI at all.** Estimation's per-story confirmations and
  test-design's free-standing condition-table round consolidate into ONE screen per flow:
  all reads and validation first with zero board writes, at most one bundled question
  round for genuinely unresolvable inputs, then the validated content plus the exact
  write plan on a single screen and ONE approval before `--execute`. The per-story
  analysis (factor counts → complexity bucket → the 5-task hours) and every documented
  outcome — 5 `[Testing]` tasks per story with iteration/area/Activity/estimates and the
  parent link, titled test cases with Steps XML and Tested By links, the coverage table —
  are unchanged; the coverage table's facts now come from the ledger plus a fresh story
  read instead of agent memory. The manual `AZURE_DEVOPS_EXT_PAT` shell export dies with
  the transport (the legacy name still resolves from `.env` for users who kept it).
- `skills/test-design/references/test-case-mechanics.md` rewritten for the script surface:
  spec shape, Steps-XML doctrine as the script builds it, link-direction facts; all az
  command blocks and the file+`$STEPS` trick removed.
- **Recommended permissions trimmed** (`settings.example.json`): the `Bash(az boards:*)`,
  `Bash(az devops:*)`, `Bash(az extension:*)` allows and the `Bash(az boards work-item
  delete:*)` ask are gone — no tracker flow issues `az` anymore, so the remaining az rules
  serve only the azure-integration skill (the Azure resource plane, unchanged by this
  release). Docs (`docs/azure-devops.md`, `docs/configuration.md`, `README.md`, the
  scaffolded consumer README template) updated to match.

### Fixed
- **The setup wizard now saves what its Figma step collected.** Typing a Figma File Key
  through the wizard and saving left `config/project.json` with the template's empty
  `fileKey` — the next `ui-check:` step then had no file to fetch its baseline from. The
  save path managed only the `azure` and `kb` blocks; the Figma answers were prefilled on
  a re-run and then silently dropped on every save (only the token *value*'s path to
  `.env` worked). The block is now written like the others — mirror-the-screen, in the
  documented `{ "fileKey": ..., "token": { "envSecret": ... } }` shape, with the
  `FIGMA_TOKEN` fallback db/api already had. Caught deterministically by the first live
  release-gate run (`verify-wizard.js`, defect W2); the other three optional groups were
  audited for the same gap — Azure DevOps and Knowledge Base ride the managed-block
  writer, DB and API ride the environment-file writer — Figma was the only orphan.
- **Angle-bracket text in a field hint renders instead of vanishing.** Hint text was
  interpolated raw into `innerHTML`, so the browser parsed the Figma hint's literal
  placeholder — `figma.com/design/<FILE KEY>/...` — as an HTML tag and swallowed it,
  hiding the one token the hint exists to explain (first live gate run, defect W1). All
  three hint injection points (standard fields, the read-only environment name, secret
  defaults fields) now escape, and the ui tests pin an angle-bracket placeholder
  rendering literally at each of them.
### Removed
- `references/tracker/ado-boards-cli.md` (az-flavored; kept in 0.19.0 explicitly "retired
  by Phase 2") — superseded by `references/tracker/ado-boards.md`. No `az` invocation
  remains anywhere in the task-estimation or test-design surface.

## [0.19.0] — 2026-08-26
### Added
- **A provider-neutral tracker layer** (`scripts/lib/tracker/`) — resolution
  (`resolveTracker`, fail-closed on no/many/unsupported providers), a `WritePlan` ledger
  (declared intents, first failure stops, no retry/no cleanup, IDs of completed steps
  survive a later throw), a per-project field-metadata cache
  (`.agentex/cache/tracker-fields-ado.json`, schemaVersion-stamped, gitignored by default
  with a documented `!.agentex/cache/` commit opt-in, `--refresh-fields` to rebuild), and
  an **Azure DevOps REST adapter** over Node's built-in fetch: work-item show/WIQL/create
  (with server-side `validateOnly`)/patch, attachment upload, field metadata with
  `$expand=allowedValues`, test-plan suites/cases/points, suite-entries add, and test
  runs/results. Capability flags (`validateOnly`, `attachments`, `testPlans`/`testRuns`,
  `relations`, `dialect`, `query`) are shaped so a future Jira adapter (plain-JSON
  dialect, JQL, no test-plan APIs, no Tested-By) fits without interface rework — a
  provider gap is detected and told to the user, never silently substituted. Zero runtime
  npm dependencies; every module carries a sibling offline test with an injected fake fetch.
- **Three bug-filing discipline evals** — `discipline-bug-filing-one-gate`,
  `discipline-bug-filing-ledger`, `discipline-bug-filing-cache-refresh` — one per new
  user-visible rule; recorded as authored, pending the release run on the installed build.

### Changed
- **Bug filing is one gate, fail-closed, and ledger-accounted — and no longer needs the
  Azure CLI at all.** The old flow forced 7 mandatory interactions (max 10) and ~10–12
  `az` process launches per filing; the PAT only reached `az` if the user remembered a
  manual `AZURE_DEVOPS_EXT_PAT` export (the likely root of the reported field failures);
  custom picklists were never pre-validated; a post-create failure hid the orphan bug's
  ID; and the duplicate check failed OPEN. Now `bug-report-azure` collects and validates
  everything first with zero board writes — parent story really is a User Story, the
  duplicate check **fails CLOSED**, severity/priority/custom picklists check against the
  **project's real values** (a stale cache rejection surfaces the live options with
  `cacheStale: true`), screenshots keep the two-pass evidence gate, and the server
  pre-validates the create — then shows ONE consolidated screen (validated fields + the
  exact write plan) and takes ONE approval. Writes run in a fixed fail-closed order
  (attachments → create → parent link → ReproSteps/evidence patch) behind an exact
  per-write ledger: done with ID + URL or not-done with the reason, created IDs always
  reported, nothing retried, no cleanup without the user. The PAT is read from `.env` by
  the scripts themselves and sent only in the Authorization header. Windows quirks die
  with the transport: no more cmd.exe quoting/@tempfile passing, no 8191-char
  command-line ceiling on repro HTML, no `PYTHONIOENCODING` workaround.
- **Test-case mechanics moved home.** `testplan.js` now lives with the skill that owns
  test cases — `skills/test-design/scripts/` — rebuilt directly on the tracker layer (no
  move-then-rewrite); bug filing invokes it cross-skill for create-case / fail with the
  same ledger guarantees (an orphaned Test Case or a run left InProgress is a named
  ledger line, never a silent state). The shared ADO boards CLI reference moved out of
  the Azure *resources* skill to the new plugin-root `references/tracker/ado-boards-cli.md`
  (consumers: task-estimation and test-design, which still drive `az` until their own
  migration); `azure-integration` now covers only the Azure resource plane. Every path
  that pointed at the old homes was re-pointed; `/estimate-story` and `/design-test`
  behavior is unchanged.
- **Scaffold/migration:** `.gitignore` gains `.agentex/cache/` (a cache, safe to delete,
  rebuilt on demand); the existing m05 picks it up on legacy projects and never re-adds
  the ignore line over a user's `!.agentex/cache/` commit opt-in.

### Removed
- `skills/bug-report-azure/scripts/_lib.js` (the az process launcher: `shQuote`,
  `@tempfile` arg passing, the cmd.exe `%VAR%` expansion guard, hardcoded
  severity/priority tables) and the old az-based `testplan.js` — superseded by
  `scripts/lib/tracker/` and the rebuilt scripts. No `az` invocation remains anywhere in
  the bug-filing surface.

### Credits
- Pattern harvest from **PR #16** (closed with credit, not merged): the `validateOnly`
  create pattern, the `uploadAttachmentBinary` and `patchWorkItem` fetch shapes, the
  `resolvePat` pattern (env order inverted to put the scaffolded `AZURE_PAT` first), the
  ledger's done/not-done messages, and the list-picklist semantics that became the
  field-cache builder.
- **PR #4** and **PR #11** (closed with credit, not merged): Jira operation semantics and
  field mappings, recorded as design input for the Phase-3 Jira adapter.

## [0.18.0] — 2026-08-25
### Added
- **A flake is reported, not retried away.** Nothing in the execution path said what to do
  when a scenario failed for a reason that had nothing to do with the app, so the call was the
  executor's to improvise — and both improvisations are harmful: a silent retry turns an
  intermittent defect into a green tick, and a defect filed against a network blip sends the
  tester after a bug that was never there. The browser-testing skill now carries a **Flake
  doctrine**, and `references/playwright-cli.md` a symptom list that separates "the app never
  answered" (retry once, that scenario only, from a clean state) from "the app answered and the
  answer was wrong" (a defect — never retried). A scenario that only passed on its one retry is
  **FLAKY**: out of the pass/fail tally, named in the tally line, reported under its own
  *Unstable results* heading with both attempts' evidence and the attempt-1 symptom verbatim,
  and kept out of `bugs/bug-list.md` because nothing is proven yet. The same app failure twice
  is a FAIL reported as reproduced on 2 of 2 attempts; the same infrastructure symptom twice is
  BLOCKED. `flaky` became a first-class status in `extent-report.html` — own color, stat card,
  donut segment, and a rollup that can never read green — and the orchestrator may not
  re-dispatch an executor to obtain a cleaner report, which is the same silent retry one level
  up.
- **The Setup Wizard speaks English.** The schema had carried `titleEn`/`labelEn` twins that
  nothing ever read, so a tester who does not read Arabic faced ~190 strings of Arabic-only UI
  with no way out of it. Every string now renders through `L(ar, en)` (the page's own copy) or
  `loc(obj, key)` (anything the schema supplies), with an EN/ع toggle in the header that redraws
  the current screen without losing what was typed, remembers the choice, and sets `lang`/`dir`
  so the layout reads the right way — four RTL-only CSS rules became logical properties. Arabic
  is still the boot default, so an existing tester sees exactly the wizard they had.
  `node scripts/wizard/server.js --lang=en` (or `/setup?lang=en`) opens it in English directly,
  and `/init-test` now addresses the user in whatever language they have been using instead of
  one hardcoded Arabic line. Twelve schema strings that had no English twin were written, and
  three new guards make a one-language string a test failure: every Arabic-bearing schema string
  must have a non-empty twin, every `L()` call must carry both sides, and the English copy of
  every screen must still be present.

### Fixed
- **A Figma rate limit no longer costs the tester every ui-check in the run.** A parallel
  regression is two Figma calls per `ui-check:` step, so a 19-step sweep fired 38 at once and
  the limiter answered 429 — a status `fetch_baseline.js` had no branch for, so all 19 checks
  BLOCKED on designs that had not changed in weeks. 429 and 5xx are now retried (`Retry-After`
  honoured, then exponential, plus jitter so 19 callers do not come back in the same instant
  and earn the same 429), and every successful fetch leaves a copy in `test/.ui-baselines/`,
  keyed on file key + node + scale with a sidecar carrying the dimensions, node identity and
  variants. That cache is a **fallback, never a first choice**: the live design is always
  fetched first, because a cache read that quietly stood in for a design that HAD moved would
  produce a confident wrong PASS — worse than any BLOCKED. So it is read only after a
  transient failure, never on a 403 or a 404 (broken config has to stay visible), never past
  the 7-day ceiling (`--cache-max-age-days`, and `--no-cache` turns it off), and never
  silently: a fallback emits `cached: true`, `cachedAt` and a reason, the skill requires that
  caveat in the step report, a conforming result is PASS + warning rather than a clean PASS,
  and a deviation names the cache date so nobody files a design *change* as a defect.
- **`/define-flow` no longer edits the file it was given.** Walkthrough mode forbade
  rewriting the user's spec and then instructed writing a note into it — invariant #11 with a
  hole in the middle, next to an ambiguous "the recorded step" that made reaching for the
  original the easy read. A definition session now writes exactly two things: its draft in the
  transient scratch, and the new spec file confirmed at ASSEMBLE. The cross-reference line
  keeps its value as an *offer* — the one line that may ever be added to an original, and only
  after the user says yes; a no is a complete outcome, and both paths are named either way.
- **`/optimize-login`'s session check actually runs on a QA machine.** `session.js` required
  `playwright` bare, which resolves through the PLUGIN's install directory — so a project
  that had run `npm i -D playwright` still got `Cannot find module` with a stack, curable
  only by a `NODE_PATH=` prefix buried in one doc line. It now resolves the package from the
  project (working directory upwards, monorepo hoists included, `NODE_PATH` still honoured)
  and, when it genuinely is missing, prints the install command instead of a resolver stack.
  It also hardcoded `channel: "chrome"`, demanding a Google Chrome install on machines where
  `npx playwright install chromium` had already provided a browser; the bundled Chromium is
  now the default, with `--channel` / `PLAYWRIGHT_CHANNEL` to opt into a real browser and no
  silent substitution when the one you asked for will not launch. New `--headed` flag.
  `preflight.js` probes the package the same way now, next to `playwright-cli`, so a missing
  library shows up as a preflight line instead of as a resume that dies mid-run.
- **A failed session resume no longer leaks a browser.** Only the landmark check closed the
  browser it had launched, so a bad URL, a navigation timeout or any context error left a
  headless browser running for the rest of the run — one per attempt, noticed as memory
  rather than as an error. Everything past launch now closes on the way out, and a missing
  state file is reported before a browser is started at all. Covered by a new
  `session.test.js` (16 cases) that fakes the browser, so it runs with no browser installed.
- **Logging in is the job, not a forbidden action.** The executor agent carried the rule
  "skip auth-gated actions: no real signup / login / checkout" while the rest of the plugin
  handed it test users, `defaults.password`, an `/optimize-login` skill and a `login.mode`
  setting — so an executor that read its own instructions literally skipped every scenario
  behind a login, which is most of them. The rule now says what is actually off limits
  (creating an account, completing a payment or any other irreversible transaction, real
  personal data) and names logging in with a configured test user as expected work; a spec
  naming a user the active environment does not define is BLOCKED, never improvised.
- **`login.mode` reaches the run that needs it.** The wizard collected it and
  `config/project.json` stored it, but no reader in the run path ever looked at it, so
  choosing "reuse the saved session" changed nothing. The orchestrator now resolves it
  alongside the environment (absent → `fresh`) and injects it into every executor as
  `LOGIN_MODE`, and the executor knows both branches. The wizard also wrote `"per-test"`
  where every doc and template said `"fresh"`; new projects get `"fresh"` and the old
  spelling keeps working as a synonym.
- **Saved login sessions are gitignored for real.** A Playwright storage-state file is a live
  bearer token, and the docs called `test/.auth/` "gitignored by convention" — but the only
  entry `/init-test` ever wrote was `.env`, so on every scaffolded project a `git add -A`
  after an `/optimize-login` run committed a working session. The shared scaffold action now
  ensures three entries — `.env`, `test/.auth/`, `.playwright-cli/` — appending only what is
  genuinely missing (a project already ignoring one under any common spelling keeps its own
  line), and migration **m05** (renamed `gitignore-env` → `gitignore-secrets`) backfills them
  into existing projects.
- **Spec files named in a non-Latin script get usable session names.** A session label is a
  spec file name, and sanitizing it to ASCII left nothing at all for an Arabic or CJK title —
  every such label collapsed to `-`, so a whole suite ran as `-`, `-2`, `-3` and the session
  name (which is also the screenshots/logs folder) no longer said which spec had failed.
  `init_run.js` now falls back to `spec<n>-<digest of the label>` — distinct per spec, stable
  across runs — trims leading/trailing separators from sanitized names, and echoes the label as
  given back on each session (`sessions[name].label`) so the report can print the spec's real
  title next to its ASCII session. Covered by a new `init_run.test.js`.
- **m03 env-split no longer resolves alias collisions by file order.** Six legacy names mean
  `portalUrl` and two mean `db.name`; when two of them held different values and the JSON
  field was unset, the first line in the .env won, the second was reported as "JSON wins over
  .env <KEY>" — about a value that had just been written from the .env in that same run — and
  its line was then deleted, discarding a value the tester had set. Entries are now grouped by
  target: agreement carries once and removes every alias, disagreement is left completely
  untouched (nothing written, no .env line removed) and raised as a `[manual]` item naming the
  colliding keys, which withholds the version stamp until the tester picks.
- **`settings.example.json` now matches what a run actually issues.** It allowed no `node`
  command while the plugin does all its non-browser work through nine bundled `node` scripts
  (a permission prompt at every one of them); `Bash(npm install *)` never matched anything
  (prefix rules need `:*`); `Edit(./src/**)` left `Write`/`MultiEdit` free to reach the same
  files; `Bash(rm -rf:*)` was defeated by `rm -fr` and by Windows `Remove-Item`; and `curl`/
  `sqlcmd` were pre-approved rather than prompted. Secret reads (`.env`, `*.pem`, `*.key`,
  `*.pfx`, `id_rsa*`, `.npmrc`, `test/.auth/`) are now denied, destructive git and delete
  commands are denied per spelling, and a `//notes` block explains each choice plus the two
  entries a tester must adapt. [docs/configuration.md](docs/configuration.md) no longer
  claims protections the file did not have.

## [0.17.0] — 2026-08-17
### Added
- **Customizable test-user fields — one shared, consumer-owned field schema.** The wizard's
  fixed user field set (phone/email/role/notes) and fixed defaults pair (password/OTP) are
  now descriptor arrays in the consumer's `config/project.json` (`userFields` +
  `defaultsFields`): defined once, shared across ALL environments — every user's form in
  every environment shows the same fields; only *values* are per-environment. A field-set
  editor affordance (users page + defaults section, never a step) adds, renames, removes,
  marks secret, and reorders fields: a **rename** migrates the key in every environment
  file in one batch save (riding the multi-environment save-all); a **removal** is
  consented with its blast radius (the environments holding values under the key) and both
  appear in the review's operations list. Removed/renamed-away keys are the one exception
  to the unknown-prop preservation rule — every other hand-added property still survives
  (invariant #11). A custom field can be **marked secret**: the wizard renders the
  established env-var-NAME + value pair (prefill `USER_<HANDLE>_<KEY>` per user,
  `DEFAULT_<KEY>` per defaults entry), the file stores `{ "envSecret": "NAME" }` and the
  typed value goes only to `.env` (invariant #5) — never to JSON, logs, or the review
  (names-only summary). The account **handle stays required and fixed** — it keys the
  `users` object and specs reference it. Engine/UI/server are schema-driven end to end
  (`buildUsers` whitelist removed); the save validates descriptor arrays (key pattern,
  uniqueness, reserved `handle`, `text|email|number|url` type vocabulary) and refuses
  invalid `envSecret` names in user/defaults entries. First-time users who customize
  nothing get exactly the historical built-in set; the effective arrays are always written
  back to `config/project.json` (explicit round-trip, no hidden divergence).
- **Migration m11 `user-field-schema`** — backfills the built-in `userFields`/
  `defaultsFields` arrays into an existing `config/project.json` that carries none
  (m09-style: additive, idempotent, only the missing array is added, a customized schema
  is never rewritten, environment files and user values are never touched). The
  `config/project.json` template ships the same arrays for fresh scaffolds.
- **Multi-environment wizard — one session manages every environment.** The setup wizard
  now shows all environments (on disk or added this session) on a new environments-manager
  page that opens the environment group, with state badges (on disk / new / edited /
  default) and explicit controls. Add asks interactively whether to start blank or copy
  **safe sections** from an existing environment — test-user values and defaults values
  only; connection targets (portalUrl, db, api) are never offered and never inherited.
  Rename and delete — the wizard's first destructive capability — sit behind double
  consent (a confirm dialog naming the exact file operation, then the review step's
  operations list) and execute only through the one batch save: `/api/save` takes every
  dirty/new environment plus explicit `ops` (each carrying `confirmed: true`), validated
  whole by the engine's `planSave` — un-consented ops are refused, rename sources and
  deletes must name files the project actually has, collisions and path escapes are
  refused, at least one environment must remain after all ops, and the final
  `defaultEnvironment` must name a post-save file (invariant #10 extended over the
  rename/delete arithmetic); the response echoes every file op performed. Renaming the
  default updates `defaultEnvironment` inside the same confirmed save; deleting the
  default requires designating a new one in the same dialog; adding never re-points it
  (first-configured-claims-default unchanged). The environment-name field is now a
  read-only label whose one rename affordance routes through the confirm dialog — the
  accidental type-a-new-name fork is gone. Editing prefills from each environment's own
  file and merges back onto it, now including per-user entries (hand-added user
  properties survive a save — invariant #11). On a 2nd+ environment the db/api
  env-var-name fields prefill a suffixed suggestion (`API_TOKEN_UAT`) so two environments
  don't silently share one `.env` secret slot. `/api/config` enumerates every
  environment (unreadable files are flagged and excluded from editing; pristine samples
  are reported by name only, never as editable data); the legacy single-environment save
  payload is still accepted.
- **Knowledge Base wizard page** — the `kb` block of `config/project.json` was buildable
  by the engine and fillable by text import, but had no page. A new optional project-group
  page collects `kb.baseUrl` + `kb.project`, and the KB Ask API key goes to `.env` under
  the fixed `KB_ASK_API_KEY` name that `ask_kb.js` reads (secret field, never written to
  JSON, never shown).
- **Migration m10 `phantom-sample-env`** — detects a pristine leftover sample sitting
  under a non-default name beside a real environment (all three conditions must hold; a
  lone pristine sample on an unconfigured project is legitimate scaffolding) and emits a
  `[manual]` offer that withholds the version stamp. Removal happens only through the
  consented re-run `node scripts/migrate.js --remove-phantom-sample` — the engine's first
  consent-flag (`ctx.flags`) — never silently; renaming the file or changing any value in
  it (claiming it) also clears detection. `/update-agentex` relays the offer and re-runs
  the engine with the flag only after explicit user confirmation.

### Changed
- **Wizard pages map one-to-one to config files.** The setup wizard's steps are reordered
  into two labeled, contiguous groups that mirror the config model instead of interleaving
  it: first the project group (Project Basics → Azure DevOps → Figma → Knowledge Base, all
  writing `config/project.json`), then the environment group (Environment → Test Users →
  Database → API, all writing `environments/<name>.json`), then review. Every card head
  carries a monospaced target-file chip naming the ONE file that page writes (live-updating
  with the environment name); the steps track shows the group labels. The environment-name
  field moved off the first page to the top of the environment group — naming the file is
  the first act of environment configuration, not a project setting — and its answer key is
  renamed `defaultEnvironment` → `envName` everywhere (schema, engine, text-extraction
  labels, UI). `project.json.defaultEnvironment` remains derived output only
  (first-configured-claims-default, unchanged). The review step is schema-driven — one tab
  per file-keyed output, a names-only `.env` keys summary (values never shown) — and its
  reconciliation notice now enumerates **every** pristine sample the save will remove
  (`/api/config` reports the full `pristineSamples` list, the same scan the save uses),
  not just the one under the default name. Prefill/preserve semantics (invariant #11) are
  untouched: only where fields appear changed, never what saving preserves.
- **Default environment name is `qc` (was `qa`)** — still a prefilled, freely editable
  default, not a presumption, and now one shared constant (`DEFAULT_ENV_NAME` in
  `scripts/wizard/engine.js`, required by `server.js` and `migrate.js`, mirrored by the
  schema default/placeholder and the `ui.html` fallbacks). The sample template is
  `templates/environments/qc.json`; legacy migrations on projects without a
  `config/project.json` now create `environments/qc.json`.

### Fixed
- **Environment name integrity — no phantom sample environment.** The scaffold used to
  copy the sample environment unconditionally, so a wizard save under any other name left
  it behind as a never-configured environment that runs could silently resolve against.
  The sample is now copied only when `environments/` has no environment files at all (one
  rule shared by `/init-test`, its re-runs, and m07 fill-gaps); the wizard's save
  reconciles away a differently-named sample that is *structurally pristine* — identical
  to a sample shape the plugin ever shipped, i.e. zero user values — listing the removal
  on the review step first and echoing it in the save response (`reconciled: [...]`);
  `/api/config` reports pristine scaffolding (`samplePristine`/`projectPristine`) instead
  of prefilling it as "your existing configuration". First-configured-claims-default: a
  `defaultEnvironment` pointing at a pristine sample (or at no file) is scaffolding, so
  the first environment the user actually configures claims it — and `/api/save` rejects
  any save whose final `defaultEnvironment` would name no post-save file. A file that
  differs from the sample in any value is user-touched: prefilled, protected, and never
  reconciled.

## [0.16.1] — 2026-08-14
### Fixed
- **Browser-session isolation across concurrent executions.** The shared playwright-cli
  `default` session is now prohibited in every mode. Sequential runs and define-flow
  sessions previously used it, so two executions on one machine — e.g. two Claude Code
  windows — landed on the same browser and could kill each other's session. `init_run.js`
  now generates each run's unique session names (label + time + random tag,
  collision-checked against every existing execution; the label `default` is rejected),
  sequential mode scaffolds its run folder before the first browser action, define-flow
  generates its own unique session name, and teardown discipline is explicit everywhere:
  an execution closes ONLY the sessions it created — `close-all` / `kill-all` never run
  as part of an execution (a user-requested global cleanup is the only exception).
  `settings.example.json` now gates `close-all` / `kill-all` behind an `ask` prompt.

## [0.16.0] — 2026-08-13
### Added
- **`/define-flow` — guided flow definition.** The flow is defined by doing it, not by
  writing it: an agent-led session proposes each step, executes it in a live browser the
  moment the user agrees, and the user asserts the actual outcome before the next step is
  defined. Forward-only correction, one sitting; values a step surfaces — and user-supplied
  inputs that must be unique per run (e.g. a registration email) — are captured
  symbolically / as fresh disposable data so fresh runs resolve them live; each confirmed
  step is appended immediately to a scratch draft (a late crash loses nothing confirmed);
  integration steps stay catalog-only; the
  session writes no `executions/` evidence (only the offered validation run does). Output
  is a normal natural-language spec (stateful chain, existing conventions) saved under the
  project's suite folder and runnable unmodified via `/execute-test`. Pointing the command
  at an existing spec walks it step by step, clarifies unclear steps with the user, and
  saves the defined flow as a new file — the original gains only a top note pointing to it.
- Eval cases `trigger-define-flow`, `discipline-define-flow-execute-before-next`,
  `discipline-define-flow-forward-only`, `discipline-define-flow-symbolic-values`
  (automated lane), plus a live-lane log in `evals/README.md` for manual define-flow
  sessions against a public practice target.

## [0.15.0] — 2026-08-13
### Added
- **`ui-check:` spec steps — design conformance inside test runs.** A scenario can now
  assert "this screen matches the approved design" as an executed, evidenced step:
  `ui-check: figma <node-id|frame URL>` or `ui-check: image <path>`, each with
  `mode: exact` (every visible detail; no silent tolerance — suspected rendering noise
  is confirmed with the user before any verdict) or `mode: reference` (only the
  enumerated details can fail; layout drift is a warning). A new `ui-check` skill owns
  the semantics; the bundled `fetch_baseline.js` resolves baselines deterministically
  (Figma REST render downloaded before the short-lived URL expires, node-id
  normalization, variant enumeration, structural image validation) and exits
  OK/BLOCKED only — an unresolvable baseline is BLOCKED with a named reason, never
  improvised. Same form factor is mandatory (mismatch = a named **view mismatch
  error**, never PASS/FAIL); named viewports ship with defaults (desktop 1440×900,
  tablet 768×1024, mobile 390×844), overridable via a `viewports` block. Both images
  land in the run's evidence tree; a failed check files through the existing Azure bug
  flow with baseline + actual attached. Docs: `docs/ui-check.md`.
- **extent-report: first-class `warning` and `viewMismatch` statuses.** The
  run-summary JSON contract widens from 5 to 7 statuses — own colors, pills, stat
  cards, legend rows, and donut segments; coverage counts both as exercised. Backward
  compatible: run-summary JSONs without the new keys render exactly as before.
- **Figma config plumbing.** `config/project.json` template gains the `figma` block
  (`{ "fileKey": "", "token": { "envSecret": "FIGMA_TOKEN" } }`), `.env.example` the
  `FIGMA_TOKEN=` key, the setup wizard an optional Figma step, and
  `scripts/migrations/09-figma-config.js` adds both to existing projects
  additively/idempotently (house rule: scaffold-convention change ⇒ migration).
- Eval cases: `trigger-ui-check` plus four discipline cases
  (`blocked-baseline`, `view-mismatch`, `reference-mode`, `exact-noise`) with
  schematic screenshot fixtures — no network needed.

### Changed
- Wizard UI polish: SVG logo mark (replaces the emoji glyph), real stepper
  connector elements instead of the `::before` hack, intro layout/spacing cleanup.

### Fixed
- **bug-report-azure: untrusted text no longer touches the shell command line.** On
  Windows `cmd.exe` re-parses the command string and expands `%VAR%` even inside
  double quotes, so bug titles, area paths, assignees, etc. could break the `az` call
  or leak secret environment variables. All untrusted values now reach `az` through
  its native `@<tempfile>` argument mechanism — only an inert file path hits the
  shell. Covered by new unit tests for `_lib.js`, `create-bug.js`, and `testplan.js`.

## [0.14.0] — 2026-08-13
### Added
- **`/update-agentex` — project migration command.** Updating the plugin never
  updated the consumer project; now one command migrates a project scaffolded by ANY
  older version to the installed version's conventions. A bundled engine
  (`scripts/migrate.js` + one state-detecting module per migration under
  `scripts/migrations/`) does every file change deterministically: renames
  `integrations/` → `integration/`, absorbs legacy `agentex.config.json` KB settings,
  splits a keys-only `.env` into `config/project.json` + `environments/<env>.json`
  (values carried into their new homes — never reset; secrets and unrecognized keys
  stay in `.env` untouched), carries catalog `connection` blocks into the environment
  `db` block (catalogs themselves only flagged), ensures the `.gitignore` entry and
  `CLAUDE.md` bullet, fills missing scaffold pieces, and flags spec-convention drift
  without ever rewriting user specs or old `executions/` runs. Apply-then-report;
  clean git tree required (git is the rollback; the gitignored `.env` is rewritten
  loss-proof by writing JSON homes first); idempotent (second run: zero writes,
  "already up to date"); an interrupted run is completed by committing (or
  git-restoring) the partial state and re-running.
- **Version stamp** `.agentex/version.json` — written by `/init-test` at scaffold
  time and refreshed by every migration; stamp-less legacy projects are inferred
  from their files on first run.
- Eval case `discipline-update-agentex-relay` — the agent must run the engine, relay
  its report, hand-edit nothing, and print no secret values.
- Contributing rule: any PR changing scaffold conventions must ship a
  `scripts/migrations/` module (see `docs/contributing/conventions.md`).

### Changed
- `scripts/init.js` now delegates to the shared scaffold library
  (`scripts/lib/scaffold.js`) and stamps `.agentex/version.json` on first scaffold;
  the wizard's legacy `.env` key mapping moved to `scripts/lib/env_key_map.js`,
  shared with the migrator. No behavior change to scaffolding itself.

### Fixed
- Wizard test suite no longer launches a real browser on every run: `server.js`
  gained a `--no-open` flag and `server.test.js` always passes it. The `/init-test`
  user flow is unchanged (browser still opens for the human).
- README version badge tracks releases again (was stuck at 0.8.1).

## [0.13.0] — 2026-08-12
### Added
- **Behavioral eval suite** — new `evals/` folder with 9 cases in three families
  (trigger / negative / discipline), each as `prompt.md` + `graders/*.md`, with
  self-contained fixture projects for the db/api catalog-discipline cases. Layout follows
  `claude plugin eval` (early access); until it unlocks, cases run manually via fresh
  subagents — the 2026-08-12 baseline results are recorded in `evals/README.md`.

### Changed
- **Setup wizard rework** — 7-step flow: file import (BRD/PDF/Word) moved off the numbered
  steps to a dedicated screen; imported test users merge by handle instead of clobbering
  the list; environments can be added in isolation without changing the project default;
  per-step localized validation (environment/env-var names, at least one test user);
  secrets are written under the env var name the user chose; review & save reflects the
  screen exactly; the UI locks into a terminal done state after save; binary uploads are
  refused honestly with no temp-file litter.

### Fixed
- **`bug-report-azure` skill was undiscoverable at runtime** — its frontmatter description
  contained an unquoted `: `, so YAML parsing failed and the skill loaded with empty
  metadata (silently invisible in v0.12.0). Description is now quoted;
  `claude plugin validate` passes.
- **`/ask-kb` command loaded with empty metadata** — same unquoted-`: ` frontmatter issue
  in its description; now quoted.

## [0.12.0] — 2026-08-06
### Added
- **Interactive Setup Wizard** — `/init-test` now launches a local web-based setup wizard
  (`http://127.0.0.1:7373/setup`) immediately after scaffolding files. A dark-mode RTL
  Arabic UI guides the user through 8 ordered steps: project basics, test environment,
  test users (dynamic list), Azure DevOps, DB connection, API integration, AI file import
  (BRD/PDF/Word → Claude extracts fields automatically), and a review & save screen.
  Results are written directly to `config/project.json` and `environments/<env>.json`.
- `scripts/wizard/schema.json` — portable wizard step/field definition shared between
  the local plugin server and the planned website wizard (Phase 2).
- `scripts/wizard/engine.js` — config file mapper and validator with no external
  dependencies; usable by both the local server and a future web app.
- `scripts/wizard/ui.html` — self-contained wizard UI supporting `mode=local` (writes
  files via local server) and `mode=web` (downloads JSON files as a ZIP — Phase 2).
- `scripts/wizard/server.js` — zero-dependency Node.js HTTP server that serves the
  wizard UI, handles save/schema/config/extract/done API endpoints, and opens the
  browser automatically (Windows/macOS/Linux).

## [0.11.0] — 2026-08-06
### Added
- **Project config files** — settings split out of `.env` into their proper homes: new
  `config/project.json` (Azure org/project/team, KB settings, `login.mode`,
  `defaultEnvironment`) and `environments/<env>.json` (`portalUrl`, `defaults`, `users`
  keyed by descriptive handle, `db`, `api`). Full walkthrough and key reference in
  `docs/configuration.md`.
- `{ "envSecret": "NAME" }` convention: any secret-valued field in the JSON config
  (`password`, `token`) is either a plain string (team-known throwaway test credential)
  or a reference naming the `.env` variable holding the real value — the JSON files
  themselves never carry a secret.
- `--env` flag on `run_db.js` / `run_api.js` selects `environments/<env>.json` for the
  run; naming an environment with no file is an error (available environments are
  listed), never a silent fallback.
- `/init-test` scaffolding now creates `config/project.json` and a sample
  `environments/qa.json` alongside the (now secrets-only) `.env`.

### Changed
- `.env` becomes secrets-only. Every reader resolves the new config files first and
  falls back to the old `.env` variables (`QA_TARGET_URL`, `DB_*`, `AZURE_*`, `KB_*`)
  when the files or blocks are missing, so existing projects keep working unchanged.

## [0.10.0] — 2026-08-06
### Changed
- `/init-test` file scaffolding now runs as a bundled script (`scripts/init.js`) in a single
  call instead of agent-performed steps — deterministic, idempotent (`[created]`/`[skipped]`
  report, never overwrites, `CLAUDE.md`/`.gitignore` append-only), and it refuses to run
  inside the plugin folder itself. The command keeps the conversational steps (fill `.env`
  values, permissions reminder, playwright preflight) as agent instructions.

## [0.9.0] — 2026-07-28
### Added
- `optimize-login` skill: pay a web application's login cost once per session instead of once
  per test. Drive the login live, reduce it to the smallest script that works, verify by
  landmark, save `storageState`, then reload that session into a fresh browser and continue.
  Measured on a real project: ~197s of agentic login per scenario became **~38s once, then
  ~8s** per later run.
- `skills/optimize-login/scripts/session.js` — the only app-agnostic part, usable as a library
  (`isAuthenticated` / `saveSession` / `resumeSession`) or as a CLI
  (`session.js resume --state <path> --url <url> --absent <selector>`) to check whether a saved
  session is still alive. It verifies **before** saving, so a half-finished login cannot write
  a valid-looking state file, and **after** loading, because a state file outlives the session
  it describes — age is reported, never trusted (a 15-minute-old session was dead while a
  47-minute-old one restored cleanly).
- Authentication is verified by landmark, never by URL: a login page carrying
  `?returnUrl=/dashboard` satisfies any path-based check while the user is still logged out.

### Notes
- The skill deliberately ships **no catalogue of known login pitfalls**. Those are findings
  from exploring one application and belong in that application's notes (the page map's
  `gotchas`); shipping them as doctrine invites reading the next login through the wrong lens.
  What generalises is the loop, the landmark rule, and the session contract.
- Gates are surfaced, never defeated: a page-rendered captcha can be read by a person or the
  agent; reCAPTCHA/hCaptcha/Turnstile and received OTPs mean running headed and letting a
  person finish — the session is still saved afterwards. `storageState` covers cookies and
  localStorage only, so IndexedDB-based auth cannot be resumed this way.

## [0.8.1] — 2026-07-21
### Added
- `/ask-kb <question>` command — ask the project's Knowledge Base a question directly
  (standalone, outside a test run). `/ask-kb <project>: <question>` targets a project.
  Read-only, advisory only.

## [0.8.0] — 2026-07-21
### Added
- `ask-kb` skill: explicit `kb:` step to query a project's KB Ask API for advisory,
  natural-language answers (never used as PASS/FAIL evidence). Sends `x-api-key` from
  `KB_ASK_API_KEY` when set (never logged); maps `401` to a non-retryable BLOCKED, honors
  `Retry-After` on `429`, surfaces the `cached` flag, and documents the API's `sonnet` default.
- `kb:` step handling wired into `qa-executor` and noted in `browser-testing`; `.env.example`
  gains `KB_ASK_BASE_URL` / `KB_PROJECT` / `KB_ASK_API_KEY`.

## [0.7.0] — 2026-07-14

### Added
- **Deterministic runner scripts** — mechanical work moved from agent reasoning into code:
  - `run_api.js` (api-integration) — executes one cataloged API request via Node fetch:
    catalog-only enforcement, param validation, env resolution, evidence log, status/body
    assertions; prints PASS/FAIL/BLOCKED JSON.
  - `run_db.js` (db-integration) — executes one cataloged query via sqlcmd: catalog-only,
    **DDL ban and param sanitization enforced in code**, env-based connection
    (`SQLCMDPASSWORD` only), row-count assertions.
  - `preflight.js`, `init_run.js`, `merge_run.js` (browser-testing) — one-call tool checks,
    execution-tree scaffold, and bug-evidence merging.

### Changed
- Split the `integrations` skill into **`api-integration`** and **`db-integration`** (sharper
  triggering, engine-specific references/scripts/templates per skill).
- Consumer catalog folder renamed `integrations/` → **`integration/`**.
- References rewritten runner-first; curl/manual sqlcmd remain as documented fallbacks.

## [0.6.0] — 2026-07-14

### Added
- **`integrations` skill** — test scenarios can now include `api:` / `db:` steps (verify via
  API, check a DB row, seed data). Execution is **catalog-only**: the agent runs exclusively
  the named, parameterized requests/queries the user defines in the project-root
  `integrations/` folder (`*_api.json` via curl, `*_db.json` via sqlcmd/SQL Server) — it never
  composes its own SQL or HTTP. Writes run if cataloged; DDL (`DROP`/`TRUNCATE`/`ALTER`) is
  refused even if cataloged. Secrets stay in env vars — catalog files hold only env-var names.
- References: `api-requests.md` (curl preflight/install, auth, assertions, logging) and
  `sqlcmd.md` (preflight/install, env-based connection, substitution/escaping rules).
- Catalog samples scaffolded by `/init-test` into `./integrations/`.
- `qa-executor` and browser-testing now route `api:`/`db:` spec steps through the skill;
  results logged to the session's `logs/` as evidence.

### Changed
- Permissions: `curl` moved from deny to allow (it was browser-era theater); `sqlcmd` allowed.
- `.env.example`: new Integrations section (`API_BASE_URL`, `API_TOKEN`, `DB_SERVER`,
  `DB_NAME`, `DB_USER`; password via `SQLCMDPASSWORD`).

## [0.5.0] — 2026-07-14

### Added
- **`test-design` skill** — analyze a User Story's ACs into test conditions, map them to
  titled test cases, create them in ADO with structured steps (Steps XML), and link them
  `Tested By` to the story, ending with a coverage check. Project conventions (persona,
  journey step map, setup steps, languages, extra categories) live in the consumer project at
  `.agentex/test-template.md`, scaffolded from the bundled template on first run.
- **`/design-test <ids>` command** — entrypoint for the test-design flow.
- Reference `test-case-mechanics.md`: Steps XML format, file+`$STEPS` quoting trick,
  `TestedBy-Forward` direction rule, the CLI no-delete gotcha and DELETE-ME workaround.

### Changed
- Moved the shared `azure-devops-cli.md` reference from `task-estimation/references/` to
  `azure-integration/references/` — azure-integration is now the Azure toolbox shared by the
  ADO workflow skills (task-estimation, test-design).
- Recommended permissions: deny agent reads of `executions/**` run artifacts.

## [0.4.0] — 2026-07-14

### Added
- **`extent-report` skill** (contributed by @mabdel130, PR #1) — turns a finished run's results
  into a standalone interactive `extent-report.html` dashboard (dark theme, donut chart,
  per-status stat cards, expandable per-test-case steps) next to `report.md`, generated by
  `scripts/make_html_report.js`.
- browser-testing REPORT/MERGE steps now mention the optional dashboard.

### Fixed
- Donut chart rendered invisible when a single status covered 100% of the run (SVG full-circle
  arc collapse) — segments are now capped just under 360°.

## [0.3.0] — 2026-07-14

### Added
- **`task-estimation` skill** — estimates QA effort for Azure DevOps User Stories
  (complexity buckets from scenarios/fields/validations/integrations) and creates 5
  `[Testing]` tasks per story, one story at a time with confirmation.
  Reference: `references/azure-devops-cli.md` (`az boards` / `az devops` mechanics).
- **`/estimate-story [ids]` command** — entrypoint for the estimation flow; defaults to the
  current sprint's stories.
- `/init-test` now also scaffolds a keys-only `.env` (no values, no credentials) and ensures
  it's gitignored.
- `.env.example`: `AZURE_TEAM`, `AZURE_ASSIGNEE`, and the `AZURE_DEVOPS_EXT_PAT` shell-export
  auth pattern.
- Recommended permissions: `az boards` / `az devops` / `az extension` and read-only base `az`
  commands allowed; destructive ones (`work-item delete`, `webapp deploy`, `blob upload`,
  `aks get-credentials`, `group create`) gated behind a prompt.

### Changed
- `.env` is no longer denied to the agent — it may read config keys; secrets must never be
  printed or passed (instruction-level rule).
- Plugin description & keywords updated for the Azure DevOps estimation capability.

## [0.2.0] — 2026-07-13

### Changed
- Renamed the `website-qa` skill to **`browser-testing`**.
- Moved the Azure CLI reference out into a new **`azure-integration`** skill.
- Simplified `.env.example` to target URL + Azure DevOps values.
- Reduced recommended permissions to a `playwright-cli` wildcard allow.

### Added
- `/execute-test` and `/init-test` commands, bundled sample specs (`test/suite1/`), and the
  `executions/` output scaffold.

## [0.1.0] — 2026-07-12

- Initial release: `website-qa` skill (sequential & parallel modes), `qa-executor` subagent,
  `/qa-test` command, playwright-cli & azure-cli references, recommended permissions.
