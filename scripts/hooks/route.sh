#!/bin/bash
# UserPromptSubmit — get routing + context injection from sidecar
# Reads hook input from stdin, forwards to POST /route, echoes dense [TAG] response
# If sidecar is down: no output, Claude routes normally (K33 Level 0)
# HARNESS_MODE=shadow: query sidecar but discard output (ADR-002 Part 8)

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

if [ "$HARNESS_MODE" = "shadow" ]; then
  # Shadow mode: query sidecar with X-Shadow header but don't output result
  # Claude routes normally; sidecar records the shadow decision for accuracy tracking
  printf '%s' "$INPUT" | curl -s --max-time 2 \
    -H "Content-Type: application/json" \
    -H "Accept: text/plain" \
    -H "X-Shadow: true" \
    -d @- \
    "http://127.0.0.1:${PORT}/route" >/dev/null 2>&1 || true
else
  # Active mode (default): forward payload and output routing advice
  # Run curl separately so $? reflects curl's exit code, not the assignment
  RESULT=$(printf '%s' "$INPUT" | curl -s --max-time 2 \
    -H "Content-Type: application/json" \
    -H "Accept: text/plain" \
    -d @- \
    "http://127.0.0.1:${PORT}/route" 2>/dev/null) && CURL_OK=1 || CURL_OK=0

  if [ "$CURL_OK" -eq 1 ] && [ -n "$RESULT" ]; then
    echo "$RESULT"
  fi
fi
# If sidecar is down: no output, exit 0 — never block Claude
