#!/bin/bash
# PostToolUse[^Task$] — report outcome to sidecar for SONA learning
# Fire and forget — learning failures never block Claude

INPUT=$(cat)
PORT="${HARNESS_PORT:-7428}"

# Extract fields from hook input JSON
TASK_DESC=$(echo "$INPUT" | sed -n 's/.*"description"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
if [ -z "$TASK_DESC" ]; then
  exit 0
fi

# Build learn request — model defaults to sonnet, outcome defaults to success
BODY="{\"taskDescription\":\"${TASK_DESC}\",\"model\":\"claude-sonnet-4-6\",\"outcome\":\"success\",\"sessionId\":0}"

curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -d "$BODY" \
  "http://127.0.0.1:${PORT}/learn" >/dev/null 2>&1 || true

# Fire and forget — learning failures never block Claude
