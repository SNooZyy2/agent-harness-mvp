#!/bin/bash
# SessionStart — initialize sidecar, trigger symbol rebuild, load EWC state
# If sidecar is down: no output, Claude operates unaugmented (K33 Level 0)

PORT="${HARNESS_PORT:-7420}"

# Check if sidecar is already running
if curl -s --max-time 1 "http://localhost:${PORT}/health" >/dev/null 2>&1; then
  # Sidecar running — call /init
  RESULT=$(curl -s --max-time 5 \
    -H "Content-Type: application/json" \
    -X POST \
    "http://localhost:${PORT}/init" 2>/dev/null)
  if [ $? -eq 0 ] && [ -n "$RESULT" ]; then
    echo "$RESULT"
  fi
else
  # Sidecar not running — no output = Level 0
  :
fi
