#!/bin/bash
# Stop event — gracefully shut down the sidecar (ADR-002 Hook #8)
# Fire and forget — shutdown failures never block Claude

PORT="${HARNESS_PORT:-7420}"

RESULT=$(curl -s --max-time 5 \
  -X POST \
  "http://127.0.0.1:${PORT}/shutdown" 2>/dev/null) || true

if [ -n "$RESULT" ]; then
  printf '%s\n' "$RESULT"
fi
