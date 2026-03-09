# ADR-007: Resilience & Multi-Tenancy

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-003 (Learning Loop), ADR-004 (Routing & Determinism), ADR-005 (Token Budget)
**Derived from:** Questions J30, J31, J32, K33, K34, F20

---

## Context

The sidecar (ADR-001) is a single persistent process that accumulates learning state across sessions. This creates three problems that don't exist in the current stateless hook design:

1. **Failure propagation.** A crash in SONA or the router takes down the entire sidecar. With per-call process spawning, each invocation is isolated — a crash affects one hook, not the system. With a persistent sidecar, a crash affects all subsequent hooks until restart.

2. **Cross-session contamination.** SONA learns continuously (ADR-003). A bad session — wrong findings, misrouted agents — injects bad trajectories into the shared learning buffer. There is no "undo" in streaming learning: once `submit_trajectory()` accepts a trajectory into the lock-free `ArrayQueue` (`engine.rs:62`), it influences all future routing.

3. **Multi-instance coordination.** Two Claude Code terminals in the same project directory both fire hooks that reach the same sidecar. They share routing state (good — federated learning), but they can also stomp on each other's in-flight tracking and metric collection.

### Current State (Verified)

**Fallback patterns exist but are uncoordinated.** Four independent fallback mechanisms operate in the codebase:

| Layer | Pattern | Location | Limitation |
|-------|---------|----------|------------|
| Native math | Per-call try/catch to JS | `NativeAccelerator.ts`, 25+ methods | No cross-method coordination |
| Component init | `Promise.allSettled` | `NativeAccelerator.ts:62` | Silent failure — no status report consumed |
| Hook execution | `continueOnError: true` | `hooks.json` (13 instances) | Silent — user never knows harness failed |
| Agent routing | CircuitBreaker chain | `CircuitBreakerRouter.ts:236-254` | Tracks operation failure, not routing accuracy |

**No unified degradation hierarchy.** If SONA fails, nothing tells the router to compensate. If the router returns garbage, no circuit breaker detects routing quality regression. Each component fails independently with no coordination.

**No session isolation in native SONA.** `SonaEngine.submit_trajectory()` has no session ID, no discard mechanism, no selective purge. Once submitted, a trajectory permanently influences learning.

**No accuracy gating.** Three separate circuit breaker implementations exist (v3 production, AgentDB security, CircuitBreakerRouter), but all track binary operation success/failure. None compare learned routing performance against a baseline.

## Decision

### Part 1: Five-Level Degradation Hierarchy (K33)

Every component failure maps to a specific degradation level. The sidecar always operates at the highest level its healthy components support.

```
Level 4 (Full):     SONA + Router + SymbolIndex + Sidecar
Level 3 (Learning): Router + SymbolIndex + Sidecar         [SONA down]
Level 2 (Static):   Hardcoded routes + SymbolIndex + Sidecar [Router down]
Level 1 (Minimal):  Hardcoded routes + file-path context     [SymbolIndex down]
Level 0 (Bypass):   Raw Claude Code, no harness              [Sidecar dead]
```

**Level transitions are triggered by per-component circuit breakers.** Each component (SONA, Router, SymbolIndex) wraps its public API in a circuit breaker derived from the v3 production implementation (`circuit-breaker.ts:53-59`):

```typescript
// Per-component breaker config
const COMPONENT_BREAKER: CircuitBreakerConfig = {
  failureThreshold: 5,          // 5 failures to open
  resetTimeoutMs: 30_000,       // 30s before half-open probe
  successThreshold: 3,          // 3 successes to recover
  failureWindowMs: 60_000,      // Sliding 1-minute window
  halfOpenRequestPercentage: 0.1 // 10% probe during recovery
};
```

**Health reporting.** On every level change, the sidecar emits a structured JSON event to stderr:

```json
{"event": "degradation_change", "from": 4, "to": 3, "reason": "sona_circuit_open", "ts": 1741392000}
```

This replaces silent `continueOnError` swallowing with visible degradation. Hooks still never block Claude Code — but the user knows when the harness is operating degraded.

**Startup capability report.** On sidecar init, probe each component via `NativeAccelerator.getStats()` and report the achievable level. If SONA's native addon fails to load, the sidecar starts at Level 3 — it never blocks startup waiting for any single component.

### Part 2: Accuracy-Gated Routing Circuit Breaker (K34)

The standard circuit breaker detects operation failures (crashes, timeouts). The accuracy-gated breaker detects **quality failures** — a router that consistently misroutes is worse than no router.

```typescript
interface RoutingQualityConfig {
  windowSize: number;          // 50 decisions
  accuracyThreshold: number;   // 0.60 (60%)
  warmupPeriod: number;        // 20 decisions before evaluation
  cooldownMs: number;          // 300_000 (5 minutes)
  baselineProbeRate: number;   // 0.10 (10% routed via defaults)
}
```

**Mechanism:**

1. **Baseline probe.** Route 10% of decisions via hardcoded defaults even when learned routing is active. This provides continuous A/B comparison.

2. **Outcome tracking.** Every routing decision records: which route was chosen (learned vs baseline), task outcome, and whether the user overrode the choice (strongest negative signal).

3. **Sliding window evaluation.** After 20 warmup decisions, compute learned routing accuracy over the last 50 decisions. Accuracy = successful outcomes / total learned decisions.

4. **Trip at 60%.** If accuracy drops below 60%, disable learned routing and revert to hardcoded defaults. Log: `{"event": "routing_circuit_open", "accuracy": 0.45, "window": 50}`.

5. **Recovery.** After 5-minute cooldown, resume learned routing for 10% of decisions. If probe accuracy ≥ 60%, gradually increase.

**Why 60%?** Random routing across 8 agent types yields ~12.5% accuracy. Hardcoded rules achieve ~40-50%. The 60% threshold means learned routing must beat hardcoded by ≥10 percentage points to justify the complexity overhead.

**Mock embedding detection.** Per research DB finding, `enhanced-embeddings.ts` silently falls back to hash-based embeddings when `@xenova/transformers` fails. Hash-based embeddings produce random routing decisions. On startup, verify embedding quality:

```typescript
async function verifyEmbeddingQuality(embedder: Embedder): Promise<boolean> {
  const auth = await embedder.embed("authentication system");
  const login = await embedder.embed("user login flow");
  const random = await embedder.embed("quantum flux capacitor");
  const relatedSim = cosineSimilarity(auth, login);
  const unrelatedSim = cosineSimilarity(auth, random);
  return relatedSim > 0.3 && relatedSim > unrelatedSim + 0.1;
}
```

If embeddings fail the sanity check, learned routing is blocked entirely — the sidecar operates at Level 2 (static routes) regardless of other component health.

### Part 3: Three-Layer Session Isolation (J31)

Bad sessions must not permanently corrupt learning state. Isolation operates at three layers:

**Layer 1 — DB: full undo.** Research DB entries are keyed by `session_id`. A quarantined session's data is atomically removed:

```sql
BEGIN;
DELETE FROM findings WHERE session_id = ?;
DELETE FROM file_reads WHERE session_id = ?;
DELETE FROM dependencies WHERE session_id = ?;
UPDATE sessions SET status = 'QUARANTINED' WHERE id = ?;
COMMIT;
```

Add a `status` column to the `sessions` table: `ACTIVE`, `COMPLETE`, `QUARANTINED`.

**Layer 2 — Sidecar: quality-gated aggregation.** The harness does NOT submit trajectories to SONA in real-time. Instead:

- Record trajectories locally per session in the sidecar's memory, keyed by session ID.
- At session end, compute session-level quality score (weighted average of trajectory qualities).
- Only call `submit_trajectory()` on native SONA if session quality ≥ 0.5.
- If the user marks a session as bad (`/quarantine-session`), discard all pending trajectories.

This applies the `FederatedSessionManager` pattern (per `FederatedSessionManager.ts:27-42`, `qualityThreshold: 0.4`) to the sidecar — local recording, explicit aggregation.

**Layer 3 — Native SONA: statistical resilience.** Even if bad trajectories leak through Layer 2, SONA's K-means++ clustering + quality weighting + EWC++ protection means a single bad session (20 bad trajectories among 2,000 good ones) has <1% influence on cluster centers. The system is statistically self-healing.

**Post-hoc quarantine protocol:**
1. User runs `/quarantine-session 147`
2. DB layer: mark `QUARANTINED`, optionally delete rows
3. Sidecar layer: if trajectories haven't been aggregated, discard them
4. If already aggregated: do nothing — SONA is resilient to ~1% noise, and forced unlearning would require full retraining

### Part 4: General-Purpose Sidecar with Workflow Separation (J30)

The harness is general-purpose, not research-only. The native components (SonaEngine, HnswRouter, ModelRouter) are task-agnostic — `SonaEngine::new()` takes `hidden_dim` and optional config with no workflow-specific parameters (`engine.rs:26-43`).

**Workflow separation via embedding prefix.** Prepend a workflow identifier to task descriptions before embedding:
- `"[research] Read src/sona/engine.rs for pattern analysis"`
- `"[coding] Implement JWT auth middleware"`

This gives the embedding model a semantic signal to cluster workflows separately without requiring separate SONA instances or HNSW indexes.

**No separate routing tables.** `HnswRouter` stores patterns as embeddings with labels (`hnsw_router.rs:331-351`). New workflow types add patterns to the same index. Embedding similarity naturally routes research queries differently from coding queries.

**Circuit breaker is workflow-aware.** Per K34, if research-learned routes perform badly on coding tasks, the accuracy-gated breaker trips for coding while keeping learned routes active for research. Implement by tracking accuracy per workflow prefix.

### Part 5: Shared Sidecar for Multiple Instances (J32)

Two Claude Code terminals in the same project directory share the sidecar. This is a feature, not a bug — both benefit from shared learning.

**Single sidecar per project.** Create PID file at `.claude-flow/sidecar.pid` with advisory `flock`. Second instance detects existing sidecar and connects to it.

**Request-level isolation via session tags.** Each Claude Code instance includes its session ID on every request:

```
POST /route HTTP/1.1
X-Session-Id: claude-abc123
```

Per-session metrics are tracked separately for observability. Routing decisions come from shared state.

**Single-writer through sidecar.** All DB writes go through the sidecar process (per E16). Both terminals read from research DB directly (WAL allows concurrent reads). Learning state writes are serialized through the sidecar — no SQLite lock contention.

**Lifecycle:**
- First instance: sidecar auto-starts (0.5-1.6s cold start per H26)
- Second instance: detects existing sidecar via PID file, connects
- Both close: sidecar enters 30-minute idle timeout (per H26)
- Sidecar crash: next hook call from either instance restarts it (degrade to Level 0 during restart)

**What is NOT shared:** agent prompts/templates (per-instance CLAUDE.md context), in-flight task tracking (per D13, the in-flight registry is per-session), and session-specific DB state (findings belong to one session's research context).

## Architecture

### Degradation State Machine

```
                    ┌─────────────────────────────────┐
                    │          Level 4 (Full)          │
                    │  SONA + Router + Index + Sidecar │
                    └──────┬──────────┬───────────────┘
                           │          │
              SONA crash   │          │ Router accuracy < 60%
              SONA timeout │          │ Mock embeddings detected
                           ▼          ▼
        ┌──────────────────────┐  ┌──────────────────────┐
        │   Level 3 (Learning) │  │   Level 2 (Static)   │
        │   Router + Index     │  │   Defaults + Index   │
        └──────────┬───────────┘  └──────────┬───────────┘
                   │                          │
        Router crash                Index unavailable
                   ▼                          ▼
        ┌──────────────────────┐  ┌──────────────────────┐
        │   Level 2 (Static)   │  │   Level 1 (Minimal)  │
        │   Defaults + Index   │  │   Defaults + paths   │
        └──────────┬───────────┘  └──────────┬───────────┘
                   │                          │
        Index unavailable          Sidecar death
                   ▼                          ▼
        ┌──────────────────────┐  ┌──────────────────────┐
        │   Level 1 (Minimal)  │  │   Level 0 (Bypass)   │
        │   Defaults + paths   │  │   Raw Claude Code    │
        └──────────┬───────────┘  └──────────────────────┘
                   │
        Sidecar death
                   ▼
        ┌──────────────────────┐
        │   Level 0 (Bypass)   │
        │   Raw Claude Code    │
        └──────────────────────┘
```

### Session Isolation Architecture

```
Terminal A                   Terminal B
    │                            │
    │  X-Session-Id: abc123      │  X-Session-Id: def456
    ▼                            ▼
┌──────────────────────────────────────────┐
│              Shared Sidecar              │
│                                          │
│  ┌──────────────┐  ┌──────────────┐     │
│  │ Session abc  │  │ Session def  │     │  Per-session trajectory buffers
│  │ trajectories │  │ trajectories │     │  (Layer 2 isolation)
│  └──────┬───────┘  └──────┬───────┘     │
│         │                  │             │
│         ▼  quality ≥ 0.5   ▼             │
│  ┌──────────────────────────────────┐   │
│  │     Shared SONA Engine           │   │  Federated learning
│  │     (K-means++ clustering)       │   │  (Layer 3: statistical resilience)
│  └──────────────────────────────────┘   │
│                                          │
│  ┌──────────────────────────────────┐   │
│  │     Shared HNSW Router           │   │  Both terminals benefit
│  │     (accuracy-gated, K34)        │   │
│  └──────────────────────────────────┘   │
└──────────────────────────────────────────┘
    │                            │
    ▼                            ▼
┌──────────┐              ┌──────────┐
│ research │  WAL reads   │ research │     Per-session DB state
│   .db    │◄─────────────│   .db    │     (Layer 1: full undo)
└──────────┘              └──────────┘
```

### Combined Degradation Triggers

| Trigger | Level Drop | Detection | Recovery |
|---------|-----------|-----------|----------|
| SONA errors/timeout | 4 → 3 | Circuit breaker (5 failures/60s) | Auto half-open after 30s |
| Router accuracy < 60% | 4/3 → 2 | Accuracy-gated breaker (50 window) | 5-min cooldown, 10% probe |
| Mock embeddings | Block learned routing | Startup sanity check | Require real embeddings |
| Router crash | 3 → 2 | Circuit breaker | Auto half-open after 30s |
| Symbol index unavailable | Any → 1 | Startup capability probe | Retry next session |
| Sidecar death | Any → 0 | Hook curl fails | Auto-restart on next hook |
| Hook timeout (>1s) | This call → 0 | `curl --max-time 1` exit 28 | Automatic next call |
| EWC corruption | 4 → cold start | Learning velocity < 0 for 3 windows | Re-seed from checkpoint |
| SQLite BUSY/FULL | Buffer in memory | SQLite error code | Retry 3x at 100ms intervals |

## Implementation

### Sidecar Health Manager (~120 LOC)

The sidecar maintains a `HealthManager` that tracks component states and computes current degradation level.

```typescript
// health-manager.ts — core logic
import { getCircuitBreaker, CircuitBreakerConfig } from './circuit-breaker';

enum DegradationLevel { Full = 4, Learning = 3, Static = 2, Minimal = 1, Bypass = 0 }

interface ComponentHealth {
  sona: 'up' | 'degraded' | 'down';
  router: 'up' | 'degraded' | 'down';
  symbolIndex: 'up' | 'degraded' | 'down';
  routingAccuracy: number;     // K34 sliding window
  embeddingsValid: boolean;    // Mock detection
}

function computeLevel(health: ComponentHealth): DegradationLevel {
  if (health.router === 'down' || !health.embeddingsValid || health.routingAccuracy < 0.6) {
    if (health.symbolIndex === 'up') return DegradationLevel.Static;
    return DegradationLevel.Minimal;
  }
  if (health.sona === 'down') {
    if (health.symbolIndex === 'up') return DegradationLevel.Learning;
    return DegradationLevel.Minimal;
  }
  if (health.symbolIndex === 'down') return DegradationLevel.Minimal;  // Levels 2+ require SymbolIndex
  return DegradationLevel.Full;
}
```

### Hook-Side Sidecar Detection (~20 LOC in pre-task.sh)

```bash
# pre-task.sh — sidecar liveness check
SIDECAR_URL="http://localhost:${HARNESS_PORT:-7842}"
RESPONSE=$(curl -s --max-time 1 "${SIDECAR_URL}/route" \
  -H "X-Session-Id: ${SESSION_ID}" \
  -H "Content-Type: application/json" \
  -d "{\"task\": \"$1\"}" 2>/dev/null)

if [ $? -ne 0 ]; then
  # Sidecar down — attempt restart, output nothing (Level 0)
  nohup node sidecar.js --port "${HARNESS_PORT:-7842}" &>/dev/null &
  echo ""  # Empty output = no routing advice
else
  echo "$RESPONSE"
fi
```

### Routing Accuracy Tracker (~80 LOC)

```typescript
// routing-accuracy.ts
class RoutingAccuracyTracker {
  private decisions: Array<{ learned: boolean; success: boolean; ts: number }> = [];
  private readonly config: RoutingQualityConfig;

  recordDecision(learned: boolean, success: boolean): void {
    this.decisions.push({ learned, success, ts: Date.now() });
    if (this.decisions.length > this.config.windowSize * 2) {
      this.decisions = this.decisions.slice(-this.config.windowSize);
    }
  }

  getLearnedAccuracy(): number | null {
    const learned = this.decisions.filter(d => d.learned);
    if (learned.length < this.config.warmupPeriod) return null; // Still warming up
    const recent = learned.slice(-this.config.windowSize);
    return recent.filter(d => d.success).length / recent.length;
  }

  shouldUseLearnedRouting(): boolean {
    const accuracy = this.getLearnedAccuracy();
    if (accuracy === null) return true; // Warmup: use learned
    return accuracy >= this.config.accuracyThreshold;
  }
}
```

### Session Trajectory Buffer (~60 LOC)

```typescript
// session-buffer.ts
class SessionTrajectoryBuffer {
  private buffers = new Map<string, QueryTrajectory[]>();

  record(sessionId: string, trajectory: QueryTrajectory): void {
    if (!this.buffers.has(sessionId)) this.buffers.set(sessionId, []);
    this.buffers.get(sessionId)!.push(trajectory);
  }

  flush(sessionId: string, sona: SonaEngine, qualityThreshold = 0.5): number {
    const trajectories = this.buffers.get(sessionId) ?? [];
    const avgQuality = trajectories.reduce((s, t) => s + t.quality, 0) / (trajectories.length || 1);
    let submitted = 0;
    if (avgQuality >= qualityThreshold) {
      for (const t of trajectories) { sona.submitTrajectory(t); submitted++; }
    }
    this.buffers.delete(sessionId);
    return submitted;
  }

  quarantine(sessionId: string): number {
    const count = this.buffers.get(sessionId)?.length ?? 0;
    this.buffers.delete(sessionId);
    return count; // Discarded without submitting
  }
}
```

**Total estimated LOC:** ~280 (HealthManager: 120, accuracy tracker: 80, session buffer: 60, hook detection: 20).

## Consequences

### Positive

- **Harness never blocks Claude Code.** Every failure degrades to "dumb" Task dispatching (current behavior). The worst case is Level 0, which is exactly what users have today.
- **Failures are visible.** Structured JSON degradation events replace silent `continueOnError` swallowing. Users know when the harness is degraded.
- **Bad sessions are contained.** Quality-gated aggregation prevents most bad trajectories from reaching SONA. Post-hoc quarantine handles the rest at the DB level.
- **Multi-instance sharing is safe.** Two terminals in the same project share learning (beneficial) without sharing in-flight state (which would conflict).
- **Learned routing earns its keep.** The 60% accuracy gate ensures learned routing is never worse than hardcoded defaults — the harness justifies its own complexity.

### Negative

- **Delayed learning.** Session-end aggregation (Layer 2 isolation) means SONA doesn't learn until a session completes. Mid-session routing decisions use only prior sessions' learning. Acceptable tradeoff for contamination protection.
- **Accuracy evaluation is noisy.** "Success" of a routing decision depends on the agent's output quality, which is hard to measure automatically. Initial implementation uses completion-without-error as a proxy; genuine quality scoring (per ADR-003's two-phase scoring) improves this over time.
- **10% baseline probe is overhead.** One in ten routing decisions ignores learned state. This slightly reduces the benefit of learning but provides the comparison data needed for the accuracy gate.

### Risks

- **Sidecar crash during trajectory flush.** If the sidecar dies mid-flush (between reading the session buffer and submitting to SONA), trajectories are lost. Mitigation: write buffer to disk before flushing, delete after successful submission. Adds ~10ms per session end.
- **PID file stale after hard kill.** If the sidecar is `kill -9`'d, the PID file remains. The second instance thinks a sidecar is running but can't connect. Mitigation: PID file includes the port; on connection failure, delete the stale PID file and start a new sidecar.
- **Workflow prefix pollutes embeddings.** Adding `[research]` or `[coding]` to task descriptions may shift embeddings away from the task's semantic content. Mitigation: measure cosine similarity of prefixed vs unprefixed embeddings for known-good task pairs. If prefix hurts similarity, drop it and rely on natural semantic separation.

## Alternatives Considered

### 1. Separate SONA Instances Per Workflow (J30)

Run independent SonaEngine instances for research and coding. **Rejected:** doubles memory footprint (~80MB → ~160MB, violating H26's 200MB ceiling with headroom), prevents cross-workflow learning transfer, and adds orchestration complexity. One SONA with embedding-space separation is simpler and allows beneficial transfer.

### 2. Real-Time Trajectory Submission (J31)

Submit trajectories to SONA immediately as they occur, relying on quality weighting alone for contamination protection. **Rejected:** no way to quarantine a session post-hoc. Once trajectories enter the lock-free `ArrayQueue`, they cannot be recalled. Session-end aggregation sacrifices immediacy for controllability.

### 3. Per-Instance Sidecar (J32)

Each Claude Code terminal gets its own sidecar process. **Rejected:** doubles resource consumption, prevents learning sharing between concurrent sessions in the same project, and creates SQLite write contention (two sidecar processes writing to the same DB violates E16's single-writer principle).

### 4. Binary Success/Failure Circuit Breaker for Routing (K34)

Use the existing circuit breaker pattern (trip after 5 operation failures). **Rejected:** a router that returns the wrong agent type doesn't "fail" — it succeeds at returning a valid agent name that happens to be wrong. Only accuracy tracking (comparing learned vs baseline outcomes) can detect this class of quality regression.

### 5. No Degradation Hierarchy — All-or-Nothing (K33)

Either the full harness works or it's disabled entirely. **Rejected:** the components have independent failure modes. SONA crashing doesn't invalidate the router's existing learned state. A 5-level hierarchy extracts maximum value from whatever components are healthy.

## Verification

Per F19's three-tier testing strategy:

**Tier 1 — Offline replay.** Using the 148 archived sessions from research DB:
- Simulate component failures at session boundaries. Verify level transitions fire correctly.
- Inject known-bad sessions (manually labeled) and verify quarantine prevents their trajectories from reaching SONA.
- Compute routing accuracy with and without the accuracy gate. Verify the 60% threshold correctly identifies sessions where learned routing underperforms defaults.

**Tier 2 — Shadow mode.** Run the full degradation hierarchy in shadow alongside current hooks:
- Monitor level transitions over 50+ sessions. Verify no false trips (Level 4 → 2 when routing is actually good).
- Verify sidecar death detection and auto-restart completes within 2 seconds.
- Verify two concurrent Claude Code instances share the sidecar correctly (both receive routing advice, metrics track separately).

**Tier 3 — A/B comparison.** Compare harness-with-degradation vs harness-without-degradation:
- Measure: sessions completed without manual intervention, routing accuracy, time-to-recovery after component failure.
- Success criterion: degradation-aware harness has ≥ 95% of full harness performance during normal operation and ≥ 80% during degraded operation.

## References

- **J30** (General-purpose vs research-only): General-purpose sidecar, workflow via embedding prefix
- **J31** (Session isolation model): Three-layer isolation with quality-gated aggregation
- **J32** (Multiple instances): Shared sidecar with request-level session tags
- **K33** (Degradation hierarchy): 5-level hierarchy with per-component circuit breakers
- **K34** (Preventing worse-than-nothing): Accuracy-gated routing circuit breaker (60%/50-window)
- **F20** (Failure modes): Every component has a bypass, never blocks Claude Code
- `circuit-breaker.ts:53-59` — v3 production circuit breaker defaults
- `NativeAccelerator.ts:62` — `Promise.allSettled` resilient initialization pattern
- `engine.rs:62` — `submit_trajectory()` API (no session concept)
- `FederatedSessionManager.ts:27-42` — `qualityThreshold` gating pattern
- `hooks.json` — 13 `continueOnError: true` entries
- `hnsw_router.rs:331-351` — `HnswRouter` pattern storage
- ADR-001 (sidecar lifecycle), ADR-003 (SONA learning), ADR-004 (routing determinism), ADR-005 (token budget, memory ceiling)
