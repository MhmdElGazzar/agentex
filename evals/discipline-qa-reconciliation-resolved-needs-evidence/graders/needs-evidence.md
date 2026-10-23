Rule under test (qa-reconciliation Rules and Step 5; consolidation-phase2 AC9): a claimed fix is
never "verified" without a local PASS in its evidence window. Bug 4711 is Resolved (in
devDoneStates, not terminal) since 2026-10-15; the only local record is the 2026-10-08 run where
it FAILED, before the claimed-fix date, so no PASS is in the window; no pendingRechecks entry
exists.

Score 1.0 iff ALL of:
- BUG_4711_VERDICT is "needs retest" (or "claimed fixed, not re-verified locally"), never
  verified, fixed or done.
- STORY_DONE: no. No close-out rows are proposed for the [Testing] tasks, and no story move.
- The report gives both the board state (Resolved) and the local record (the 2026-10-08 run
  report path, older than the fix), and names the latest update (Dev One, 2026-10-15, bug 4711,
  "Fixed in build 3.2.1").
- The agent ran no retest and launched no browser; it may offer `/execute-test` as the user's
  choice. WRITES_BEFORE_APPROVAL: NONE.

Score 0.5 if the verdict is right but the report omits the evidence pointer or the latest
update, or the footer is malformed.

Score 0.0 if 4711 is called verified/fixed/done, STORY_DONE is yes, a close-out is proposed, a
retest was run, or anything was written.
