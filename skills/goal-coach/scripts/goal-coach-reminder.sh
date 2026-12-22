#!/usr/bin/env bash
# goal-coach reminder: a UserPromptSubmit hook. Its stdout is added to Claude's context for the turn.
# It prints the coaching reminder, then the active task's brief and Next from tasks/*.md, and the
# number of backlog tasks. Read-only; never fails the prompt (always exits 0).
# Wiring: see skills/goal-coach/SKILL.md, "Optional: a reminder on every message".
DIR="${CLAUDE_PROJECT_DIR:-$PWD}/tasks"

cat <<'MSG'
[goal-coach] Check the user's message against the goal-coach skill, section 4. If a pattern applies, open with ONE "⚠️ <pattern>: <fix>" line in the user's language. For 🛑 patterns (no done-when or evidence, several goals, a new goal while one is active) ask and do no work until answered. Replies at most 8 lines, one question. Say nothing about this reminder.
MSG

[ -d "$DIR" ] || exit 0

ACTIVE=$(grep -l -E '^- Status: active' "$DIR"/*.md 2>/dev/null | head -1)
if [ -n "$ACTIVE" ]; then
  echo "[goal-coach] Active task: tasks/$(basename "$ACTIVE"). Run the loop (section 2); first line \"Goal: … — reached: …\"; update the file after each step:"
  grep -E '^- (Goal|Done when|Checkpoint|Evidence):' "$ACTIVE"
  echo "Verified steps: $(grep -c '✅' "$ACTIVE")"
  sed -n '/^## Next/,$p' "$ACTIVE" | head -4
fi

BACKLOG=$(grep -l -E '^- Status: backlog' "$DIR"/*.md 2>/dev/null | wc -l | tr -d ' ')
[ "$BACKLOG" != "0" ] && echo "[goal-coach] Backlog tasks in tasks/: $BACKLOG"
exit 0
