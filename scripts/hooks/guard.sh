#!/bin/bash
# PreToolUse[^Bash$] — block dangerous commands
# This is the ONLY hook that may exit nonzero
# If sidecar is down or no block → allow (fail-open, ADR-002)

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

RESULT=$(printf '%s' "$INPUT" | curl -s --max-time 1 \
  -H "Content-Type: application/json" \
  -d @- \
  "http://127.0.0.1:${PORT}/guard" 2>/dev/null)

if [ $? -eq 0 ] && echo "$RESULT" | grep -q '"block":true'; then
  echo "$RESULT"
  exit 1  # Block the command
fi
# Sidecar down or no block → allow (fail-open)
