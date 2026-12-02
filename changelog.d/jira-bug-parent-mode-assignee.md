### Added
- Jira bug filing can create the bug as a sub-task under its story: set `jira.bugIssueType` (for example a custom `Sub-bug` type) and `jira.bugLinkMode: "parent"`, and the plan becomes create (with the story as parent) → attach screenshots, with no issue link. A type that does not fit the mode stops the dry run and lists the sub-task types the project has.
- Jira bug filing accepts `me` (the API token's owner), `story-assignee`, `unassigned` or an accountId as the assignee, so a user whose email is hidden or differs from the one tried can still be assigned. Every value is checked against the site before the approval screen.

### Changed
- On Jira, a bug spec no longer needs a severity when the project's create screen has no severity field; it is still required, and validated, when the screen has one.
- Azure DevOps bug filing refuses the Jira-only assignee keywords instead of sending them as a name.
