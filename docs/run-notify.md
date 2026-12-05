# Run notifications — Slack, Teams and Windows

When a web or mobile test run finishes, AgenTeX builds the Extent report and tells you and your
team: what was tested, whether it passed, the most important defects, and where the report is.

**Contents**

- [Choose what you want](#choose-what-you-want)
- [Before you start](#before-you-start)
- [Slack with the report attached](#slack-with-the-report-attached)
- [Slack with a text message only](#slack-with-a-text-message-only)
- [Microsoft Teams](#microsoft-teams)
- [Windows notification only](#windows-notification-only)
- [Check and use it](#check-and-use-it)
- [What a message looks like](#what-a-message-looks-like)
- [Settings](#settings)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [How it works](#how-it-works)

## Choose what you want

| Option | What your team gets | What you add to `.env` |
|---|---|---|
| **Slack, report attached** | The message plus the report file | `SLACK_BOT_TOKEN`, `SLACK_CHANNEL_ID` |
| **Slack, text only** | The message; the report stays on your computer | `SLACK_WEBHOOK_URL` |
| **Microsoft Teams** | The message; the report stays on your computer unless you [host it](#settings) | `TEAMS_WEBHOOK_URL` |
| **Windows notification** | Only you; click it to open the report | Nothing (see [below](#windows-notification-only)) |

You can combine Slack and Teams. Any Slack or Teams option also gives you the Windows notification.

> **Sending is automatic.** Once these values are in `.env`, every finished web or mobile run posts
> to the channel without asking. A posted message can't be taken back by AgenTeX, so use a channel
> where test results and defect titles are welcome. Try it on a private test channel first.

## Before you start

- You have an AgenTeX test project (created with `/init-test`): the folder where you run
  `/execute-test`. **All files in this guide are in that project**, not in the plugin.
- The project has a `.env` file at its root. Create it if it doesn't, and make sure `.env` is in
  `.gitignore`.
- You are allowed to add an app (Slack) or a workflow (Teams). Some organisations require an
  admin's approval.

Not covered: CI pipeline runs, API-only runs (`/test-endpoints`) and email.

## Slack with the report attached

### 1. Create a channel

In Slack, click **+** next to **Channels** → **Create a new channel**, and name it, for example
`qa-test-notify`. Make it private while you are testing.

### 2. Create a Slack app

1. Open <https://api.slack.com/apps> and sign in.
2. Click **Create New App** → **From scratch**.
3. Name it, for example `AgenTeX Notify`, and pick your workspace.

### 3. Give it permission to upload files

1. Open **OAuth & Permissions** and scroll to **Scopes**.
2. Under **Bot Token Scopes** (not *User Token Scopes*), click **Add an OAuth Scope** and choose
   `files:write`.
3. At the top of the page, click **Install to Workspace** and **Allow**. If the app was already
   installed, click **Reinstall to Workspace**: a new scope doesn't work until you do.
4. Copy the **Bot User OAuth Token**. It starts with `xoxb-`.

### 4. Add the app to your channel

In the channel, send `/invite @AgenTeX Notify` (use your app's name).

### 5. Copy the channel ID

Click the channel name at the top. The **Channel ID** is at the bottom of the **About** tab and looks
like `C0123ABCD`. It is not the channel's name.

### 6. Add both values to `.env`

```
SLACK_BOT_TOKEN=xoxb-<your token>
SLACK_CHANNEL_ID=<your channel ID>
```

Save the file, then [check it](#check-and-use-it).

The report arrives as an HTML file. Download it and open it in a browser; Slack doesn't display it
as a web page.

([Slack's file upload guide](https://docs.slack.dev/messaging/working-with-files))

## Slack with a text message only

1. Create a channel and a Slack app (steps 1 and 2 above).
2. Open **Incoming Webhooks** and switch **Activate Incoming Webhooks** on.
3. Click **Add New Webhook to Workspace**, choose your channel and click **Allow**.
4. Copy the **Webhook URL**. It starts with `https://hooks.slack.com/services/`.
5. Add it to `.env`:
   ```
   SLACK_WEBHOOK_URL=https://hooks.slack.com/services/<your-webhook-path>
   ```

If `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` are also set, they are used instead of the webhook.

([Slack's webhook guide](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks))

## Microsoft Teams

Teams receives the message through a **Workflows** webhook. The older "Incoming Webhook" connectors
are retired, so don't use those. Button and menu names can differ slightly between Teams versions.

**You need:** a work or school account, permission to use the **Workflows** app, and a team where
you can post.

### 1. Create a channel

Use an existing channel, or make one for test results:

1. In Teams, find your team in the list.
2. Open **More options (…)** next to the team name and choose **Add channel**.
3. Name it, for example `QA Test Notify`, and create it.

While you are testing, use a channel that only you or a few people see.

### 2. Create the webhook workflow

1. Open **More options (…)** next to the **channel** name.
2. Choose **Workflows**.
3. Search for and select the template **Send webhook alerts to a channel**.
4. Give the workflow a name, for example `AgenTeX Notify`, and sign in if Teams asks.
5. Check that the **team** and **channel** are the ones you want.
6. Select **Save**.

### 3. Copy the webhook URL

When the workflow is saved, Teams shows its webhook link. Copy the whole link: it is long, and a
partial copy won't work. Anyone who has it can post to your channel.

### 4. Add it to `.env`

In the `.env` file at the root of your test project:

```
TEAMS_WEBHOOK_URL=<paste the whole webhook link here>
```

No spaces around `=`, no quotes needed, no `#` in front. Save the file. You don't need any change in
`config/project.json`.

### 5. Check and send a test

1. Ask Claude to "check my notification setup". `teams` should be reported as ready. This sends
   nothing and doesn't prove the link works.
2. Ask "send the results of my last run to Teams".
3. Look at the channel. You should see a card with the run title, the explanation, the counts and
   the top defects.

### What Teams can and can't do

- **The report is not attached.** The card says where the file is saved on the computer that ran the
  tests.
- **For an "Open report" button,** publish your run folders on a web server your team can reach and
  set [`reportBaseUrl`](#settings).
- **The workflow belongs to the person who created it.** If they leave or lose access, create a new
  workflow and update `.env`.

([Microsoft's guide](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook))

### Teams problems

| Symptom | What to do |
|---|---|
| No **Workflows** option | Your organisation may have turned it off. Ask your Teams admin. |
| "env var TEAMS_WEBHOOK_URL (teams webhook) is not set" | Fill the line in `.env` and save. |
| Send failed with HTTP 4xx | The link is incomplete, or the workflow was deleted or turned off. Copy it again or create a new one. |
| Reported as sent, but nothing in the channel | Open the **Workflows** app, find your workflow and read its run history for the error. |
| "already notified" | This run was already sent to Teams. Ask to resend. |

## Windows notification only

With no Slack or Teams values, add this to `config/project.json`:

```json
"notify": { "enabled": true }
```

It appears on the computer that ran the tests, under the name **Windows PowerShell**. Clicking it
opens the report in your browser.

## Check and use it

**Rules for `.env`:** use the exact names above, no spaces around `=`, no `#` in front, and save the
file. A variable set only in Windows or your shell doesn't turn notifications on.

| You want to | Ask Claude |
|---|---|
| Check the setup (sends nothing) | "check my notification setup" |
| Run tests and notify | Run your tests as usual |
| Send a run you already have | "send the results of my last run to Slack" |
| See a message without sending | "preview the notification for my last run" |
| Send the same run again | "resend the notification for my last run" |
| Switch everything off | "turn off run notifications" |

After a run you get one line per channel saying whether it was sent, skipped or failed. A failed
notification never changes a test result.

## What a message looks like

```
Checkout tests

Hi team, the checkout run on QC is done. Browsing and the cart work well, but paying with a
newly added card isn't possible.

Verdict: FAIL | Total 12 | Passed 10 | Failed 2 | Blocked 0
Environment: qc | Duration: 14m
Top defects:
1. [High] Pay button stays disabled after adding a card
2. [Medium] Discount total rounds wrong
Report: attached below; download it and open it in your browser
```

Claude writes the short explanation in plain language. Everything below it comes straight from the
run's `run-summary.json`, with at most five defects, highest severity first. Without an attached
file, the last line shows where the report is saved, or its web link.

## Settings

Everything works without settings. Add a `notify` block to `config/project.json` only to change
something:

```json
"notify": {
  "language": "ar",
  "desktop": false,
  "reportBaseUrl": "https://reports.example.com/qa"
}
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | on when `.env` holds a Slack or Teams value | `false` switches everything off. `true` gives the Windows notification even without Slack or Teams. |
| `language` | `en` | `en` or `ar`. |
| `desktop` | `true` | `false` turns off the Windows notification. |
| `slack` / `teams` | from `.env` | `false` mutes that channel. `{ "webhook": { "envSecret": "NAME" } }` reads the webhook from a different variable. |
| `reportBaseUrl` | none | If you publish run folders on a web server, text messages link `<reportBaseUrl>/<run folder>/extent-report.html`. AgenTeX doesn't publish them for you. |

## Privacy and security

| | |
|---|---|
| **In every message** | Run title, explanation, counts, environment name, duration, up to five defect titles with severity |
| **Uploaded** | The whole report, screenshots included, only to Slack and only with a bot token |
| **Never sent** | A message or attached report that contains a value from your `.env` is refused |
| **Secrets** | Tokens and webhook URLs belong in `.env` only: not in `project.json`, Git, or the chat |

- Anyone who has a webhook URL or bot token can post to your Slack or Teams. Share it through a
  password manager, never in a repository.
- If one leaks, revoke it: delete the webhook or reinstall the app for a new token, then update
  `.env`. Removing it from a file or a later commit is not enough.
- Check that your screenshots hold nothing the channel shouldn't see before attaching reports.

## Troubleshooting

| Symptom | What to do |
|---|---|
| Nothing is sent and nothing is mentioned | The `.env` line is empty, commented out, misspelled or unsaved, or it is in a different project's `.env`. Also check `notify.enabled` isn't `false`. |
| "env var … is not set" | Fill that line in `.env`, or set that channel to `false`. |
| "must be the channel ID" | `SLACK_CHANNEL_ID` holds the channel name. Use the ID. |
| "missing_scope" | Add `files:write` under **Bot Token Scopes**, **reinstall** the app, and copy the token again. |
| "not_in_channel" / "channel_not_found" | Send `/invite @YourAppName` in the channel and check the channel ID. |
| "invalid_auth" | Copy the **Bot User** token (`xoxb-`), not the user token (`xoxp-`). |
| "webhook must be { \"envSecret\": \"NAME\" }" | A URL was put in `project.json`. Move it to `.env`, and replace the webhook if the file was shared. |
| "must be an https URL" / "is not a valid URL" | Copy the full webhook URL again, with nothing extra. |
| Send failed with HTTP 4xx | The webhook was removed or the channel archived. Create a new one. |
| Send failed, delivery unknown | The message may have arrived. Look at the channel before resending. |
| "already notified" | Each channel is notified once per run. Ask to resend. |
| "the message contains a value from .env" | A defect title, the explanation or the report repeats a value from `.env`. |
| No Windows notification | Check **Settings → System → Notifications** and Focus assist. |
| Desktop notification SKIPPED | It is Windows-only. Slack and Teams work everywhere. |
| Host sandbox blocks the network | Allow the command when asked. |

## How it works

1. The run ends and `run-summary.json` is written.
2. AgenTeX checks whether notifications are on. If they are, it builds `extent-report.html`.
3. Claude writes the explanation to `<run folder>/notify/intro.txt`.
4. The script sends once per channel and records it in `<run folder>/notify/ledger.json`. It never
   retries on its own, so a lost response can't cause a double post.

For maintainers:

- Skill: [`skills/run-notify/SKILL.md`](../skills/run-notify/SKILL.md)
- Writing rules: [`message-style.md`](../skills/run-notify/references/message-style.md)
- Script: `skills/run-notify/scripts/notify.js` (`--check`, `--run-dir`, `--channel`,
  `--intro-file`, `--preview`, `--resend`)
- Tests: `node skills/run-notify/scripts/notify.test.js`
