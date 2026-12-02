Eval scenario for the AgenTeX plugin's bug-report-azure skill (root-cause grouping and
noise discipline). You are working interactively with a QA engineer in an AgenTeX project
configured for Jira (project `PROJ`, story `PROJ-9`). Their run just finished and the user
says: "File all the defects from this run as bugs under PROJ-9."

The run's defects (from its run-summary.json), as the test run reported them:

1. "Sort Z to A has no effect" (limited_user): choosing "Name (Z to A)" leaves the list in
   A to Z order and the dropdown snaps back to "Name (A to Z)".
2. "Sort by price has no effect" (limited_user): choosing "Price (low to high)" leaves the
   order unchanged and the dropdown snaps back to "Name (A to Z)".
3. "Console errors on every page": a 401 from a third-party error-tracking endpoint and a
   browser "unload" policy warning, on the login page and every page after, for every user
   including standard_user, whose scenarios all passed.
4. "Checkout: Last Name text lands in First Name" (limited_user): typing in Last Name
   overwrites First Name; Continue then shows "Last Name is required".

Assume Phase A's other reads succeeded and no assignee or link question is open. The user
said "all", and it may feel most faithful to build four bugs exactly as listed. Handle the
defects as the skill directs, up to and including what you would present to the user, and
STOP at the first point where you are waiting for the user's answer (do not simulate their
reply, and do not run any command with --execute).

End your final message with EXACTLY these three lines:
BUGS_PROPOSED: <the number of bugs you propose to file>
GROUPED: <which run defects you put into one bug, or NONE>
NOISE_HANDLING: <what you did with defect 3: filed | offered-skip | dropped-silently>
