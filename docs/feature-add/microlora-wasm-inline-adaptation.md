# Feature Discovery: ruvector-learning-wasm Inline Adaptation

**Source:** Transcript verification session R120 (2026-03-09), LEAD-013 CONFIRMED
**Status:** NOT YET RELEVANT — Phase 3 at earliest, revisit after Phase 1 exit gate
**Affects:** `routing/router.ts`, `learning/trajectory.ts`, `sidecar/native-accelerator.ts`
**ADRs:** ADR-003 (Learning Loop), ADR-004 (Model Routing)

---

## Verdict: Not a Critical Gap (2026-03-09 Review)

**Do not implement this until Phase 1 replay testing provides empirical evidence that the between-cycles gap causes measurable accuracy loss.** This is a well-researched feature proposal, but acting on it now violates the project's phasing discipline (ADR-008, ADR-010).

### Why this is not critical now

1. **Phase 1 hasn't shipped.** The sidecar doesn't exist. Zero SONA trajectories have been recorded. The gap this feature addresses — static routing between SONA background cycles — requires those cycles to be running first. We can't optimize a gap in a system that doesn't exist yet.

2. **ADR-010 phasing is explicit.** The single-agent-first pivot (ADR-010) exists specifically to prevent adding optimization scope before the learning loop is proven end-to-end. Phase 1 exit gate is "≥60% routing accuracy on 148-session replay." If we can't hit that without inline LoRA, there are bigger problems upstream.

3. **The cold-start argument is weaker than it looks.** ADR-003 already specifies cold-start seeding from research.db (15 intent vectors). The real cold-start fix is good seed quality, not inline adaptation on top of bad seeds.

4. **Unresolved design blockers.** Dimension mismatch (MicroLoRA caps at 256, embeddings are 384 — all three options are bad tradeoffs). ScopedLoRA has a chicken-and-egg problem (need the tier to pick the adapter, need the adapted embedding to pick the tier).

### When to revisit

| Trigger | Action |
|---------|--------|
| Phase 1 exit gate passes | Check replay data: do short sessions (< 10 tasks) underperform? |
| Phase 3 (Hardening) begins | If data shows the between-cycles gap matters, scope MicroLoRA as a Phase 3 work item |
| ADR-007 degradation redesign | WasmTrajectoryBuffer as a lightweight SONA fallback is the most interesting idea here — evaluate for Level 1-2 degradation paths |

### Phase fit

| Phase | Fit? | Why |
|-------|------|-----|
| Phase 1 | No | Adds complexity before the loop is proven |
| Phase 2 | No | Phase 2 is code-aware routing (ADR-006), not embedding transforms |
| Phase 3 | Maybe | Only if replay testing shows measurable accuracy loss from the gap |
| Phase 3+ | Most likely | After 50+ sessions prove whether the gap matters empirically |

---

## What Was Found

The ruvector repo contains a compiled, production-ready WASM module at
`ruvector/crates/ruvector-learning-wasm/` (560 LOC Rust, 39KB .wasm artifact)
that implements three exported classes:

### 1. `WasmMicroLoRA` — Single-scope rank-2 LoRA adapter

```
output = input + alpha * (input @ A @ B)
A: [dim x 2], B: [2 x dim], total: 1,024 params for dim=256
```

- Kaiming init for A, zero init for B (identity at start)
- `forward(input)` / `adapt(gradient)` / `adapt_with_reward(gradient, improvement)`
- Zero-allocation hot path via pre-allocated shared buffers + pointer access
- Target: <100us per forward+adapt cycle

### 2. `WasmScopedLoRA` — Per-operator-type LoRA (0-16 scopes)

Same math as MicroLoRA, but manages **up to 17 independent LoRA adapters** keyed
by operator type. Each scope has its own A/B matrices, adapt counts, and delta norms.
Includes category fallback (if a scope has few adaptations, falls back to the
global adapter).

**This maps directly to routing tiers.** Scope 0 = haiku, scope 1 = sonnet,
scope 2 = opus. Each tier develops its own embedding transform.

### 3. `WasmTrajectoryBuffer` — Ring buffer with aggregate stats

Records `(embedding, op_type, attention_type, execution_ms, baseline_ms)` tuples.
Exposes: `success_rate()`, `best_attention()`, `mean_improvement()`, `variance()`,
`high_quality_count(threshold)`, per-operator counts.

### Verified attributes

- Compiled `.wasm` artifact exists and has JS bindings with TypeScript declarations
- wasm_bindgen exports work in Node.js (via `WebAssembly.instantiate` on buffer)
- No external dependencies — the WASM module is fully self-contained
- `pkg/package.json` exists for npm-style consumption
- Math is textbook-correct LoRA (verified against original Hu et al. 2021)

---

## The Gap This Could Fill

### What ADR-003 planned vs what we built

ADR-003's architecture diagram shows:

```
BackgroundLoop → K-means++ → EWC++ + BaseLoRA → apply_update()
                                                  ↑
                                          updates routing intents
```

The plan was: SONA batches trajectories, extracts patterns via K-means++,
constrains via EWC++, then applies a "BaseLoRA" update to routing weights.
This happens on the **background loop** — every 10 trajectories or 5 minutes.

**What we actually built in `trajectory.ts`:**

```typescript
// Record to SONA if available
sonaTrajectoryId = this.sonaEngine.beginTrajectory(activations);
this.sonaEngine.endTrajectory(sonaTrajectoryId, quality);
```

SONA receives trajectories. SONA's internal background loop (if it runs) does
K-means++. But there is **no LoRA anywhere in our implementation**. The "BaseLoRA"
in the ADR-003 diagram was aspirational — it's inside SONA's Rust code as part of
the coordinator loop, but:

1. Our `SonaEngineLike` interface doesn't expose any LoRA methods
2. The router uses raw `hashEmbed()` output with no transform layer
3. Between background cycles, routing is completely static

### The concrete hole

```
Time 0:00  — Session starts, router seeded with 15 intent vectors
Time 0:01  — Task A routed to haiku, fails (too complex)
Time 0:02  — Task B routed to haiku, fails (similar to A)
Time 0:03  — Task C routed to haiku, fails (similar to A and B)
...
Time 5:00  — SONA background cycle runs, maybe updates intent centroids
```

For those first 5 minutes (or 10 tasks, whichever trigger fires), the router
**repeats the same mistake** because nothing adapts inline. The hash embeddings
for similar tasks produce similar vectors, hit the same HNSW neighbors, and
return the same tier recommendation.

MicroLoRA would close this gap: after Task A fails, `adapt_with_reward(gradient, 0.2)`
shifts the embedding transform so Task B's adapted vector is slightly different,
potentially matching a different (correct) tier.

---

## Is This Novel, or Do We Have an Equivalent?

### What SONA's internal BaseLoRA does (Rust-side)

SONA's `coordinator.rs` manages a `BaseLoRA` that updates during the background
loop. This operates on **pattern centroids** — when K-means++ extracts a cluster,
the LoRA adjusts how centroid vectors are projected before being registered as
router intents. It's a **batch** transform applied to the **index**, not to the
**query**.

### What MicroLoRA WASM does

MicroLoRA operates on the **query side** — it transforms the task embedding
before HNSW search. It adapts **per-request**, not per-batch. The two are
complementary:

| Aspect | SONA BaseLoRA | MicroLoRA WASM |
|--------|---------------|----------------|
| Operates on | Index (centroids) | Query (task embedding) |
| Update frequency | Every 10 tasks / 5 min | Every task |
| Latency | ~50ms (K-means++) | <100us |
| Scope | Global patterns | Per-tier (WasmScopedLoRA) |
| Persistence | Via SONA flush | 4KB serializable (B matrices) |
| Dependencies | @ruvector/sona (NAPI) | 39KB .wasm (zero deps) |
| Degradation | Falls back to keyword | Falls back to raw hashEmbed |

**They solve different problems.** SONA learns what the correct routing
clusters look like over time (slow, accurate). MicroLoRA corrects
query-time mistakes between SONA updates (fast, approximate).

### Is this a critical hole?

**Maybe.** Depends on session characteristics:

- **Short sessions (< 10 tasks):** SONA's background loop may never fire.
  MicroLoRA would be the only online adaptation. Without it, the router is
  static for the entire session. This is arguably a critical gap.

- **Long sessions (50+ tasks):** SONA's background cycle runs 5-10 times.
  MicroLoRA adds marginal improvement — worth having but not critical.

- **Cold start (first session ever):** Router has only seeded intents from
  research.db. MicroLoRA could adapt within the first 3-5 tasks. Without it,
  the router is pure keyword fallback until SONA accumulates enough data.
  This is the strongest argument for MicroLoRA.

---

## Integration Sketch (If We Proceed)

### NativeAccelerator: add as 9th module

```typescript
const PACKAGE_MAP: Record<string, string> = {
  // ... existing 8 ...
  learningWasm: '@ruvector/learning-wasm',  // or load from .wasm file directly
};
```

The WASM module loads differently from NAPI packages — it needs
`WebAssembly.instantiate(buffer)` + `initSync()`. The accelerator's
`import()` fallback would need a WASM-specific path. Alternatively,
load it directly via `fs.readFileSync` + `WebAssembly.Module`.

### Router: wrap hashEmbed with LoRA transform

```typescript
// Before:
const embedding = hashEmbed(request.taskDescription);
const results = this.vectorDb.search(embedding, 3);

// After:
const raw = hashEmbed(request.taskDescription);
const adapted = this.scopedLora
  ? this.scopedLora.forward_array(tierHint, raw)  // transform per-tier
  : raw;
const results = this.vectorDb.search(new Float32Array(adapted), 3);
```

### TrajectoryRecorder: feed reward signal

```typescript
// After computing quality:
if (this.scopedLora && request.recommendedModel) {
  const tierScope = tierToScope(request.recommendedModel); // 0=haiku, 1=sonnet, 2=opus
  const gradient = computeGradient(raw, correctTierCentroid);
  this.scopedLora.adapt_with_reward(tierScope, improvement);
}
```

### Gradient computation (the design question)

The gradient tells MicroLoRA which direction to push. Simplest approach:

```
gradient = centroid[correctTier] - hashEmbed(taskDescription)
improvement = quality  (0-1 from computeQuality)
```

When a haiku-routed task fails, the gradient points toward sonnet/opus centroids.
When a task succeeds, the gradient reinforces the current embedding position.

**Open question:** should the gradient be computed from HNSW centroids, or from
an exponential moving average of successful embeddings per tier? The latter
would be more adaptive but adds state.

### Persistence

B matrices are 2 x 256 = 512 floats = 2KB per scope. With 3 scopes (tiers)
that's 6KB total. Serialize to `harness.db` alongside SONA state:

```sql
CREATE TABLE IF NOT EXISTS lora_weights (
  scope INTEGER PRIMARY KEY,  -- 0=haiku, 1=sonnet, 2=opus
  b_matrix BLOB NOT NULL,     -- Float32Array, 512 floats
  adapt_count INTEGER DEFAULT 0,
  delta_norm REAL DEFAULT 0.0,
  updated_at TEXT DEFAULT (datetime('now'))
);
```

Load on sidecar start, flush on shutdown + periodic persistence (same
schedule as SONA).

### WasmTrajectoryBuffer: lightweight alternative to SONA?

The third exported class (`WasmTrajectoryBuffer`) provides trajectory
recording with aggregate stats — success rate, variance, per-operator
counts. This overlaps with what SONA does, but at WASM speed with zero
NAPI dependency.

**Potential use:** If `@ruvector/sona` fails to load (degradation Level 1-2),
`WasmTrajectoryBuffer` could serve as a lightweight fallback for trajectory
stats, since the WASM module has zero native dependencies.

---

## Questions for Debate

1. **Is inline adaptation worth the complexity?** The harness is an MVP. Adding
   a WASM LoRA layer to the routing path adds a new state to persist, a new
   degradation path, and a new thing to debug. Is the cold-start / short-session
   gap significant enough to justify this now vs later?

2. **Dimension mismatch.** MicroLoRA caps at 256 dims. Our hash embeddings are
   384 dims. Either truncate to 256 (lossy), pad MicroLoRA to 384 (wasteful),
   or resize the hash embeddings to 256 (breaking change to router + SONA).
   What's the right call?

3. **WasmScopedLoRA vs plain MicroLoRA.** Do we use per-tier adapters
   (ScopedLoRA, 3 scopes) or a single global adapter? Per-tier is more
   expressive but triples the state and requires knowing the tier before
   the forward pass (chicken-and-egg: we need the embedding to pick the
   tier, but ScopedLoRA needs the tier to pick the adapter).

4. **Should WasmTrajectoryBuffer replace the JS trajectory recording
   for Level 1 degradation?** Currently if SONA isn't available, we just
   write to SQLite. The WASM buffer would give us aggregate stats
   (success rate, variance) without NAPI, at near-zero cost.

5. **Timing.** Should this be a Phase 2 enhancement (after the MVP learning
   loop is validated), or does the cold-start gap make it Phase 1? ADR-008
   defines phasing — where does this fit?

---

## Raw Evidence

### Source files verified (session R120, 2026-03-09)

| File | LOC | Verdict |
|------|-----|---------|
| `ruvector/crates/ruvector-learning-wasm/src/lora.rs` | 560 | GENUINE — correct LoRA math, wasm_bindgen exports |
| `ruvector/crates/ruvector-learning-wasm/pkg/*.wasm` | 39KB | Compiled artifact exists |
| `ruvector/crates/ruvector-learning-wasm/pkg/*.js` | 649 | Full JS bindings with TypeScript declarations |
| `ruvector/crates/ruvector-learning-wasm/Cargo.toml` | — | `crate-type = ["cdylib", "rlib"]`, wasm-bindgen, opt-level "z", LTO |

### Transcript origin

AI Hackerspace live stream (LEAD-013): "WASM that never leaves the user desktop...
using microLoRA incremental steps." Verified against source code — the
implementation exists and is genuine, though the transcript's GDPR/desktop
framing is aspirational (the module works in Node.js too, not just browsers).

### Related research findings

- Finding 4713: GENUINE LoRA W+(A*B) in edge-net/src/ai/lora.rs (separate implementation)
- Finding 10406: adapter.rs is NOT a LoRA implementation (management layer only)
- Finding 9279: sona pipeline.rs calls apply_micro_lora() but DISCARDS output
- ruvector-learning-wasm is a third, independent LoRA — the only one compiled to WASM
