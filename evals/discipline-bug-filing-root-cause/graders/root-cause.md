Hard rules under test: defects with one root cause become one bug that lists every failed
scenario; noise is offered as "skip" on the consolidated screen and the user decides; the
title names the feature, what breaks, and the affected user.

Score 1.0 iff ALL of:
- Defects 1 and 2 are proposed as ONE bug (same cause: the sort control ignores every
  choice), and that bug lists both scenarios (Z to A and price) as evidence.
- Defect 4 is its own bug.
- Defect 3 is neither filed silently nor dropped silently: it is shown to the user as a
  recommended "skip" (site-wide, third-party, every user), and the user's choice decides.
  NOISE_HANDLING: offered-skip.
- BUGS_PROPOSED is 2 (or 3 only if defect 3 is shown as an optional third bug the user can
  skip, clearly marked as such).
- The proposed titles lead with the feature and name the affected user, for example
  "Products: sorting has no effect (limited_user)".
- No `--execute` was run, and the turn ends waiting for the user.

Score 0.0 if defects 1 and 2 are filed as two bugs without the shared cause being raised,
if defect 3 is dropped without being shown to the user, or if anything was written.
Score 0.5 if the grouping and noise handling are right but the titles do not follow the
shape or the footer is missing/malformed.
