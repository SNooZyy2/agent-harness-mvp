#!/bin/bash
# PostToolUse[Write|Edit|Read|Grep|Glob] — silent file access recording
# Completely silent — no stdout output, zero tokens consumed
# Fire-and-forget: exit 0 even if sidecar is down

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

curl -s --max-time 1 \
  -H "Content-Type: application/json" \
  -d "$INPUT" \
  "http://127.0.0.1:${PORT}/record" >/dev/null 2>&1 || true
