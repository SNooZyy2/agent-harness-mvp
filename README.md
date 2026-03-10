# Agent Harness

A sidecar that teaches Claude Code to learn from its own outcomes.

> *"The models know language. The harness knows how work gets done."*

## What it does

Agent Harness sits alongside Claude Code and captures **trajectories** — the reasoning paths, routing decisions, and outcomes of every task. It turns that behavioral data into a feedback loop: what worked, what failed, and what to do differently next time.

Over time, the system stops guessing and starts *knowing*.

## Capabilities

**Routing Intelligence** — SONA learns which model handles which task. Haiku for extraction, Opus for novel reasoning. Your hundredth task is routed better than your first.

**Trajectory Recording** — Every task decomposition, strategy choice, and outcome is captured. Not the documents — the *playbook*.

**Failure Forensics** — Failures teach more than successes. The system learns what to avoid and propagates fixes automatically.

**Token Budget Control** — Hard ceiling on overhead. 10 core metrics. Auto-sleep when resources are scarce. The harness never costs more than it saves.

**Resilience** — Circuit breakers, graceful degradation, fail-open semantics. If the harness breaks, your agent doesn't notice.

**Cold-Start Seeding** — New sessions bootstrap from historical trajectories. No blank-slate problem.

**EWC++ Consolidation** — New learning doesn't destroy old learning. The system only gets smarter.

## Architecture

```
Claude Code ←→ Hook Scripts ←→ Sidecar HTTP Server ←→ harness.db
                                      │
                          ┌───────────┼───────────┐
                        SONA      Trajectory    Budget
                       Router     Recorder     Manager
```

Localhost-only. Single-agent-first. No network calls. SQLite for storage. Shell hooks for integration.

## Quick start

```bash
npm install
npm run build
npm test          # 771 tests
```

## Tech

TypeScript · Node.js 20+ · SQLite · Vitest · tsup

## Status

Phase 1–3 complete. 91% replay accuracy. Single-agent operation hardened and stable.
