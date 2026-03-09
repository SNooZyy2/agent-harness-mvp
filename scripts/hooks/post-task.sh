#!/bin/bash
# PostToolUse[^Task$] — report outcome to sidecar for SONA learning
# Fire and forget — learning failures never block Claude

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

# Forward the full hook payload to the sidecar (ADR-002: transparent relay)
# The sidecar extracts taskDescription, model, outcome from the JSON
printf '%s' "$INPUT" | curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -d @- \
  "http://127.0.0.1:${PORT}/learn" >/dev/null 2>&1 || true

# Fire and forget — learning failures never block Claude
