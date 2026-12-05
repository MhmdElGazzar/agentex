### Added

- `run-notify` skill: add `TEAMS_WEBHOOK_URL` or `SLACK_WEBHOOK_URL` to a project's `.env` and every finished web or mobile run builds its Extent report and posts a friendly summary with counts and top defects (English or Arabic) without asking, plus a Windows notification that opens the report. With `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` the report file is attached to the Slack message. `notify.enabled: false` in `config/project.json` switches it off.
