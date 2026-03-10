#!/usr/bin/env bash
set -euo pipefail

# Review loop — chains Claude Code sessions for multi-cycle PR review.
# Each step runs in a fresh context window, reads CLAUDE.md, does one job, exits.
# The PR comments are the state machine — no local state needed.
#
# Usage:
#   ./scripts/review-loop.sh <pr-number> [max-cycles]
#
# Example:
#   ./scripts/review-loop.sh 57        # review until PASS, no limit
#   ./scripts/review-loop.sh 57 5      # review up to 5 cycles
#
# Output:
#   Logs to both terminal and ./logs/review-<pr>-<timestamp>.log
#   Watch live: tail -f logs/review-57-*.log

PR_NUMBER="${1:?Usage: review-loop.sh <pr-number> [max-cycles]}"
MAX_CYCLES="${2:-0}"  # 0 = unlimited
CYCLE=1

# Setup logging
LOG_DIR="$(cd "$(dirname "$0")/.." && pwd)/logs"
mkdir -p "$LOG_DIR"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
LOG_FILE="${LOG_DIR}/review-${PR_NUMBER}-${TIMESTAMP}.log"

log() {
  local msg="[$(date '+%H:%M:%S')] $1"
  echo "$msg"
  echo "$msg" >> "$LOG_FILE"
}

# Tee all output to log file
exec > >(tee -a "$LOG_FILE") 2>&1

get_last_verdict() {
  gh api "repos/:owner/:repo/issues/${PR_NUMBER}/comments" \
    --jq '[.[] | select(.body | test("## Review Cycle"))] | last | .body' 2>/dev/null \
    | grep -oP '(?<=\*\*Verdict:\*\* ).*' || echo "NO_REVIEW_YET"
}

count_unfixed() {
  gh api "repos/:owner/:repo/issues/${PR_NUMBER}/comments" \
    --jq '[.[] | select(.body | test("## Review Cycle"))] | last | .body' 2>/dev/null \
    | grep -c '❌' || echo "0"
}

log "=== Review Loop for PR #${PR_NUMBER} ==="
log "Max cycles: ${MAX_CYCLES:-unlimited}"
log "Log file: ${LOG_FILE}"
log ""

while true; do
  # Check cycle limit
  if [[ "$MAX_CYCLES" -gt 0 && "$CYCLE" -gt "$MAX_CYCLES" ]]; then
    log "=== Reached max cycles ($MAX_CYCLES). Stopping. ==="
    log "Resume later: ./scripts/review-loop.sh ${PR_NUMBER}"
    exit 1
  fi

  VERDICT=$(get_last_verdict)
  log "--- Cycle $CYCLE | Last verdict: $VERDICT ---"

  if [[ "$VERDICT" == *"PASS (0 issues)"* ]]; then
    log "=== PASS — PR #${PR_NUMBER} is merge-ready ==="
    log "Total cycles: $((CYCLE - 1))"
    exit 0
  fi

  # Determine what this session needs to do
  if [[ "$VERDICT" == "NO_REVIEW_YET" ]]; then
    TASK="review"
  elif [[ "$VERDICT" == *"NEEDS WORK"* ]]; then
    UNFIXED=$(count_unfixed)
    if [[ "$UNFIXED" -gt 0 ]]; then
      TASK="fix"
      log "Unfixed bugs remaining: $UNFIXED"
    else
      TASK="review"
    fi
  else
    TASK="review"
  fi

  log ">>> Starting: $TASK"
  log ""

  if [[ "$TASK" == "review" ]]; then
    claude --print --dangerously-skip-permissions -p "$(cat <<EOF
You are reviewing PR #${PR_NUMBER}. This is review cycle ${CYCLE}.

Follow the Review Cycle Protocol in CLAUDE.md exactly:
1. Read ALL existing review comments on the PR — use gh api, do NOT truncate with head/tail. Read every line.
2. Read the full diff: gh pr diff ${PR_NUMBER}
3. If this is cycle 2+, verify ALL previous bugs are fixed (check the actual code, not just the comment status)
4. Review the full diff against every relevant ADR
5. Categorize findings:
   - BUGS (critical/high/minor) — all go in the bug table, all must be fixed. No severity is deferred.
   - WARNINGS — each one gets its own GitHub Issue (labeled with ADR + review-warning), linked in the warnings table
6. Post your review as a NEW PR comment in the exact format from CLAUDE.md
7. Update PR labels (review/cycle-N, review/in-progress or review/changes-needed)
8. Update issue #54 (Phase 1 Status Dashboard) with current cycle count

If you find 0 bugs, verdict is PASS. If you find any bugs (any severity), verdict is NEEDS WORK.
Warnings do NOT block the verdict — they are tracked as separate GitHub Issues.
Do NOT fix any bugs yourself — only review and report.
EOF
)"

  elif [[ "$TASK" == "fix" ]]; then
    claude --print --dangerously-skip-permissions -p "$(cat <<EOF
You are fixing bugs found in the review of PR #${PR_NUMBER}.

Follow the Review Cycle Protocol in CLAUDE.md exactly:
1. Read ALL review comments on the PR — use gh api, do NOT truncate with head/tail. Read every line.
2. Find the latest review cycle comment with ❌ items
3. For EACH bug, before writing any fix:
   a. Read the referenced file and surrounding context
   b. Read the relevant ADR section cited in the bug (e.g., if bug says "ADR-003", read that ADR)
   c. Check if the bug references other modules — read those too
   d. Understand the intended behavior from the ADR before changing code
4. Fix EVERY ❌ bug — critical, high, AND minor. No severity is skipped or deferred.
5. Run tests: npm test
6. Run lint: npm run lint
7. Run build: npm run build
8. If any test/lint/build fails, fix those too before committing
9. Commit the fixes with a message like: fix(review): address cycle N issues from PR #${PR_NUMBER}
10. Edit the review cycle comment: update each ❌ to ✅, append the fix commit section with a live GitHub commit link
11. Update PR labels to review/changes-needed
12. Push the commit

Do NOT start a new review — only fix the reported bugs and update the comment.
EOF
)"
  fi

  log ""
  log "<<< Finished: $TASK (cycle $CYCLE)"
  log ""

  CYCLE=$((CYCLE + 1))

  # Brief pause to avoid rate limits
  sleep 5
done
