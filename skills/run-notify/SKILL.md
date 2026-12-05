---
name: run-notify
description: >
  Notify the user that a test run is finished and its Extent report is ready: a Windows desktop
  notification and a Microsoft Teams or Slack message with a friendly explanation, the counts, the
  top defects and how to open the report, sent automatically. Use at the end of a web or mobile test
  run when the project's .env holds a webhook or config/project.json has notify.enabled, or for
  requests like "notify me when the tests are done", "send the test results to Teams", "post this
  run to Slack", "set up run notifications".
---

# Run Notify — tell people the run is done

## Role
You announce a finished run. The bundled script is the only thing that sends anything: it builds
the numbers and the defect list from `run-summary.json`, you write only the short explanation.

## When
- Only after the run is over **and** `extent-report.html` exists in the run folder.
- Once per run, by the orchestrator. Never from a subagent, never per scenario.
- Never in CI (`AGENTEX_CI=1` is SKIPPED by the script).
- A notification problem is reported to the user and never changes a test result.

## Flow
All commands run from the consumer project root. Each prints one JSON line (exit 0 OK / DRY_RUN /
SKIPPED, 1 send failed, 2 BLOCKED).

    NOTIFY=${CLAUDE_PLUGIN_ROOT}/skills/run-notify/scripts/notify.js

**Never ask the user whether to build the report or send the notification.** Adding the webhook was
their yes: do both, then say what was sent.

1. **Check** (the run flows do this before the report step):

       node $NOTIFY --check

   `enabled:false` → there is nothing to do; do not mention notifications. `enabled:true` → the
   Extent report is **mandatory** for this run: write `run-summary.json` and build
   `extent-report.html` via the **extent-report** skill.

2. **Write the explanation.** Read
   `${CLAUDE_PLUGIN_ROOT}/skills/run-notify/references/message-style.md`, then write two or three
   sentences in the `language` from `--check` to `<run-dir>/notify/intro.txt`.

3. **Desktop** (when `desktop:true`):

       node $NOTIFY --run-dir <run-dir> --channel desktop --intro-file <run-dir>/notify/intro.txt

4. **Team channels**: for each channel in `channels` with `ready:true`, send:

       node $NOTIFY --run-dir <run-dir> --channel teams --intro-file <run-dir>/notify/intro.txt

   `ready:false` → skip that channel and tell the user its `reason`. When the user asks to see the
   message first, add `--preview` (sends nothing).

5. **Report** one line per channel: sent, skipped, or failed with the script's `reason`. Show the
   `preview` text of what was sent.

## Results
- `FAIL` with `delivery:"unknown"` → the message may have arrived. Say so and ask the user to look
  at the channel. Never retry on your own; `--resend` only when the user says it did not arrive.
- `BLOCKED` "already notified" → leave it; `--resend` only on the user's request.
- Any other `FAIL` / `BLOCKED` → relay the reason. Do not send the message any other way (no
  `curl`, no hand-built request, no other tool).

## Setting it up
The user adds a webhook URL to the project's `.env`, and that is all:

    SLACK_WEBHOOK_URL=
    TEAMS_WEBHOOK_URL=

To **attach the report file in Slack**, the user sets `SLACK_BOT_TOKEN` (bot scope `files:write`)
and `SLACK_CHANNEL_ID` instead of the Slack webhook, and invites the app to the channel. The send
command is the same; the whole report, screenshots included, is then uploaded to that channel.
`--check` shows `attachesReport: true`. The token is a secret, handled like a webhook URL.

- A webhook URL is a secret: the user puts it in `.env` themselves. Never ask them to paste it into
  the chat, never read or print it. `--check` tells you whether it resolves.
- Say once, while setting up, that every finished web or mobile run will then post to that channel
  without asking.

Optional tuning in `config/project.json`:

```json
"notify": {
  "language": "en",
  "desktop": true,
  "reportBaseUrl": ""
}
```

- `enabled`: `false` switches everything off; `true` gives the Windows notification even with no
  webhook.
- `language`: `en` or `ar`.
- `teams` / `slack`: `false` mutes that channel; `{ "webhook": { "envSecret": "NAME" } }` uses
  another variable name.
- `reportBaseUrl`: only if the team publishes run folders somewhere reachable; the message then
  links `<reportBaseUrl>/<run folder>/extent-report.html`. AgenTeX uploads the report only to Slack
  through a bot token.

How to create each webhook: `docs/run-notify.md` in the plugin.
