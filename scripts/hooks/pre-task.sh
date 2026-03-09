#!/bin/bash
# PreToolUse[^Task$] — get routing recommendation from sidecar
# Reads hook input from stdin, forwards to sidecar, echoes dense [TAG] response
# If sidecar is down: no output, Claude routes normally (K33 Level 0)

INPUT=$(cat)
PORT="${HARNESS_PORT:-7428}"

# Extract task description from hook input JSON
# Claude Code sends: {"tool_name":"Task","tool_input":{"description":"...",...}}
TASK_DESC=$(echo "$INPUT" | sed -n 's/.*"description"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
if [ -z "$TASK_DESC" ]; then
  exit 0
fi

BODY="{\"taskDescription\":\"${TASK_DESC}\"}"

RESULT=$(echo "$BODY" | curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -H "Accept: text/plain" \
  -d @- \
  "http://127.0.0.1:${PORT}/route" 2>/dev/null)

if [ $? -eq 0 ] && [ -n "$RESULT" ]; then
  echo "$RESULT"
fi
# If sidecar is down: no output, exit 0 — never block Claude
