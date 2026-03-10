#!/bin/bash
# PostToolUse[^Task$] — report outcome to sidecar for SONA learning
# Fire and forget — learning failures never block Claude

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

# Forward the full hook payload to the sidecar (ADR-002: transparent relay)
# The sidecar extracts taskDescription, model, outcome from the JSON
RESPONSE=$(printf '%s' "$INPUT" | curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -H "Accept: text/plain" \
  -d @- \
  "http://127.0.0.1:${PORT}/learn" 2>/dev/null) || true

# Output learn response (ADR-002: 50-token allocation for learn feedback)
if [ -n "$RESPONSE" ]; then
  printf '%s\n' "$RESPONSE"
fi
