# test/ — your test specs

This is where you keep the test specifications AgenTeX runs. Nothing here is application
code — each file is a plain-language description of what to test.

## How specs are organized

- **One spec = one file.** In **parallel** mode AgenTeX dispatches one `qa-executor`
  subagent (its own isolated browser session) **per file**, so keep each file to a single
  independent feature/flow.
- **Group related specs into a suite folder** — e.g. `test/suite1/`. A suite is just a
  folder of spec files you want to run together.
- **Keep a stateful flow inside one file.** If steps depend on each other (search →
  filter → clear), put them in the same file and mark them as a stateful chain so they run
  in order in one session.

## What a good spec contains

See [`suite1/`](./suite1/) for ready-to-adapt examples. Each spec should have:

- **Target** — the URL/page under test (edit to your app).
- **Acceptance criteria** — what "correct" means, including "no console errors / failed
  network calls."
- **Scenarios** — numbered: happy path, edge cases, and negative cases.
- **Notes** — anything special (stateful order, disposable data to use).

## API & DB steps in specs

Scenario steps can reach beyond the browser using the **`integration/` catalog** at the
project root (scaffolded by `/init-test` with samples):

```
api: sample-api.get-todo(id=1) → expect HTTP 200 and title present
db:  sample-db.todo-by-title(title=qa-test-item) → expect 1 row
```

- Each `<name>.<entry>(params)` must be **defined first** in `integration/*_api.json` /
  `*_db.json` — the agent only executes cataloged entries, never its own SQL/HTTP.
- Secrets are never in the catalog or config files — they name env vars
  (`{ "envSecret": "…" }` / `tokenEnv`); values live in `.env`/your shell. Connection
  details live in `environments/<env>.json`.

## API / DB-only specs

A spec with no browser steps declares its drivers in the header, before the first `##`:

```
Drivers: api, db
```

It then runs with no browser: no `Target:` line and no `portalUrl` needed, locally or in
CI. Without a `Drivers:` line a spec is a browser spec plus the `api:` / `db:` / `kb:` /
`ui-check:` steps it uses (`ui-check:` always needs the browser).

## Linking a spec to a story

Add `Story: <id>` to the header and a `TestCase: <id>[, <id>…]` line under each scenario that
covers a test case. In an interactive run with a tracker configured, AgenTeX then asks once
before the run (move the story into test, start the Test Execution task, prepare the test
plan) and once per story after it (record the outcomes, log the measured hours, close the
task). Nothing is written without that approval, and CI ignores both lines. Details:
[Linking a spec to a story](../docs/test-execution.md#linking-a-spec-to-a-story).

## Rules the agent already follows

- Logging in is part of the job: a step like "login as expired_user" signs in with that user
  from `environments/<env>.json` (its own `password`, or `defaults.password`). What the agent
  never does is CREATE an account, complete a payment or any other irreversible transaction,
  or use real personal data — it uses disposable values like `qa.tester@example.com`. A step
  needing a user you have not defined for the active environment is reported BLOCKED, never
  improvised.
- Never reads or prints secrets, never modifies your application source.
- Captures a screenshot on every scenario (pass and fail); console errors and failed
  requests count as defects even when the UI looks fine.

## Running

- Sequential (human-in-the-loop, default): `/execute-test https://your-app.example`
- Parallel (autonomous, one session per file): ask for a "parallel regression from the
  specs in `test/suite1/`".

## Mobile app specs

Native Android/iOS specs work the same way, one folder over: `test/mobile-suite1/` (seeded by
`/execute-mobile-test` on first run — same lazy-scaffold behavior as `suite1/` above). See
[Mobile Testing](../docs/mobile-testing.md) for how a mobile spec differs (app under test and
element selectors instead of a URL and CSS selectors).

## Azure DevOps (optional)

AgenTeX can also work your ADO backlog — fill the `azure` block in `config/project.json` first
(org/project/team/assignee); legacy `AZURE_*` keys in `.env` still work as a fallback. The PAT
always stays in `.env` as `AZURE_PAT`, read by the bundled scripts themselves:

- `/design-test <story-ids>` — analyze a story's ACs and create linked test cases
  (project conventions live in `.agentex/test-template.md`, scaffolded on first run).
- `/estimate-story [ids]` — estimate QA effort and create the `[Testing]` tasks your
  `config/estimation.json` defines (`/estimate-sprint` for the whole current sprint).
