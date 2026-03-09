#!/bin/bash
# PreToolUse[^Task$] — get routing recommendation from sidecar
# Reads hook input from stdin, forwards to sidecar, echoes dense [TAG] response
# If sidecar is down: no output, Claude routes normally (K33 Level 0)

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

# Forward the full hook payload to the sidecar (ADR-002: transparent relay)
# The sidecar extracts what it needs from the JSON — no client-side parsing
RESULT=$(printf '%s' "$INPUT" | curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -H "Accept: text/plain" \
  -d @- \
  "http://127.0.0.1:${PORT}/route" 2>/dev/null)

if [ $? -eq 0 ] && [ -n "$RESULT" ]; then
  echo "$RESULT"
fi
# If sidecar is down: no output, exit 0 — never block Claude
