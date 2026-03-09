# Agent Harness MVP — Greenfield Integration Project

## Project Purpose

This is a **research-informed greenfield project** that builds a working multi-agent harness by combining the **verified genuine components** discovered during the ruvnet-research audit. The ruvnet ecosystem (claude-flow, agentic-flow, agentdb, ruvector) was analyzed across 18,400+ files. Of 13,000+ findings, only ~850 were confirmed GENUINE. This project extracts those working parts and creates a **real integration layer** that actually functions — no facades, no stubs, no inflated claims.

## Ground Truth: What Actually Works (from ruvnet-research)

### Tier 1 — Production-Quality (extract and integrate directly)

| Component | Source Package | What's Real |
|-----------|---------------|-------------|
| **Product Quantization** | agentdb | K-means++ init, PQ with learned centroids, SQ 8/4-bit, asymmetric distance. 95% real. |
| **Enhanced Embeddings** | agentdb | LRU cache (O(1) linked list), semaphore concurrency, batch dedup, multi-provider (Transformers.js/OpenAI/Cohere). 88% real. |
| **AttentionService** | agentdb | 4 mechanisms (Hyperbolic/Flash/GraphRoPE/MoE) with NAPI→WASM→JS 3-tier fallback. Flash uses canonical online softmax. 82% real. |
| **Path Security** | agentdb | Path traversal prevention, atomic writes (temp-then-rename), symlink detection. Production-grade. |
| **Config Manager** | agentdb | JSON Schema validation (Ajv), env var overrides (11 vars), 3-priority config cascade, 4 preset profiles. |
| **Health Monitor** | agentdb | Real os/v8 metrics, CPU % calculation, memory leak detection via linear regression, multi-level alerting. |
| **EmbeddingCache** | agentic-flow | 3-tier backend (native SQLite→WASM SQLite→memory), WAL mode, prepared statements, LRU eviction. Best-engineered cache. |
| **Multi-Provider Router** | agentic-flow | OpenRouter, Gemini, Anthropic routing with API translation and fallback chains. Unique value. |
| **Embedding Service** | agentic-flow | OpenAI API, Transformers.js ONNX, hash-based mock. Proper normalization. 95% real. |
| **SIMD Vector Ops** | agentdb | 8x ILP with separate accumulators, tree reduction for numerical stability, buffer pool with dimension buckets. |

### Tier 2 — Genuine Algorithms (need integration wiring)

| Component | Source | What's Real |
|-----------|--------|-------------|
| **Neural Augmentation** | agentdb/simulation | Gradient descent embeddings, RL-guided navigation (30% hop reduction), greedy search with visited set. |
| **Reflexion Controllers** | agentdb | 18 of 23 controllers genuinely implemented with real paper references (Reflexion, Voyager, Flash Attention, MMR). |
| **Poincaré Distance** | agentdb | Correct hyperbolic ball distance formula with acosh. Genuine hyperbolic geometry. |
| **Simulation Runner** | agentdb | Dynamic import, config merging, coherence scoring via coefficient of variation. |
| **Byzantine Consensus (RAC)** | ruvector-rust | Real 12-axiom distributed consensus protocol. |
| **Multi-Head Attention** | ruvector-rust | QKV projections, scaled dot-product, softmax. Genuine implementation. |
| **GPU Kernels** | ruv-fann-rust | CUDA/HIP driver loading, context init, module compilation, kernel launch. 85% real. Forward-only (no backward pass). |

### Tier 3 — Known Facades (DO NOT port, rebuild from scratch)

| Package | Facade Count | Key Issues |
|---------|-------------|------------|
| sublinear-rust | 287 | Empty stub methods, self-referential validation |
| ruv-fann-rust | 219 | No backward pass, dead GPU module (not in lib.rs) |
| ruvector-rust | 139 | HashEmbedder is FNV-1a hash (not semantic), SIMD feature-gated off by default |
| claude-flow-cli | 87 | Hardcoded command lists, no auto-generation |
| agentic-flow-rust | 77 | Native CLI passes undefined for backends |

## Behavioral Rules

- Do what has been asked; nothing more, nothing less
- NEVER create files unless absolutely necessary for achieving the goal
- ALWAYS prefer editing existing files over creating new ones
- ALWAYS read a file before editing it
- NEVER commit secrets, credentials, or .env files
- NEVER proactively create documentation files unless explicitly requested
- ALWAYS run tests after making code changes
- ALWAYS verify build succeeds before committing

## Pre-Implementation Thinking Protocol

**Code is the easy part. The value is in the reasoning that happens before it.**

Before writing any code, work through the following steps. Do not skip ahead to implementation. Cheap implementation is not a reason to skip thinking — the easier it is to ship, the more important it is to ask whether we should. Kill mediocre ideas early; every half-baked feature shipped is debt someone else inherits.

### 1. Problem Modeling
- What exact problem are we solving? State it in one sentence.
- Who experiences this problem, and how often?
- What does "solved" look like from the user's perspective?

### 2. Boundaries & Scope
- What is explicitly out of scope?
- What is the narrowest version of this that delivers value?
- Which tempting extensions should we say no to right now?

### 3. Trade-Off Assessment
- Is this feature worth its long-term maintenance cost?
- What are we NOT building if we build this?
- Does this survive the question: "Would we still build this if it took two weeks by hand?"

### 4. Data Flow & System Design
- What data does this read, write, and mutate?
- What assumptions does it make about existing state?
- How does it behave when inputs are invalid or missing?

### 5. Failure Modes
- What happens when this breaks in production?
- What are the most likely edge cases?
- How will we know it's broken? (observability, logging, alerts)

### 6. Designing for Change
- What parts of this are most likely to change in six months?
- Are we coupling things that should stay independent?
- Can we remove this feature cleanly if it doesn't work out?

## File Organization

| Directory | Purpose |
|-----------|---------|
| `/src` | Source code (TypeScript) |
| `/src/core` | Core domain modules (embeddings, attention, memory, vector-ops) |
| `/src/integration` | Integration layer connecting core modules |
| `/src/providers` | External provider adapters (OpenAI, Anthropic, Transformers.js) |
| `/src/security` | Path security, input validation |
| `/src/config` | Configuration management |
| `/src/health` | Health monitoring and metrics |
| `/tests` | All test files (mirrors /src structure) |
| `/docs` | Documentation and research references |
| `/config` | Configuration files |
| `/scripts` | Utility and build scripts |
| `/examples` | Example usage code |

**NEVER save files to root folder** — use the directories above.

## Architecture Principles

### Build Real, Not Fake
- Every module must have working tests that prove functionality — not just "it doesn't throw"
- No stub implementations. If a feature isn't ready, don't export it
- No inflated metrics or claims in comments/docs — if it's 2x faster, prove it with a benchmark
- No self-referential validation (a pattern found extensively in the ruvnet codebase)

### Design for Integration
- The ruvnet ecosystem's #1 failure was isolated packages with no real cross-package wiring
- Every module must define typed interfaces at its boundary
- Use dependency injection — no hardcoded imports of concrete implementations
- Integration tests are first-class citizens, not afterthoughts

### Proven Patterns to Follow
- **3-tier fallback cascade**: NAPI → WASM → JS (from AttentionService — this actually works)
- **Config cascade**: project file → user file → preset profile (from ConfigManager)
- **Atomic file writes**: temp-then-rename pattern (from path-security)
- **Multi-provider routing**: abstract provider interface with fallback chains (from agentic-flow router)
- **LRU with semaphore**: bounded concurrency + cache eviction (from EmbeddingCache)

### Anti-Patterns to Avoid (from ruvnet research)
- Feature-gating critical functionality off by default (ruvector SIMD)
- Dead code not wired into module system (ruv-fann GPU module)
- Passing `undefined` for required constructor params (agentic-flow-rust)
- Hardcoded lists that should be auto-generated (claude-flow-cli commands)
- Duplicate files with identical content (agentic-flow had exact duplicates)
- Simulation-only validation (sublinear-rust validated itself with its own simulations)

## Tech Stack

- **Language**: TypeScript (strict mode)
- **Runtime**: Node.js 20+
- **Testing**: Vitest (fast, ESM-native)
- **Build**: tsup or esbuild
- **Linting**: ESLint + Prettier
- **Package Manager**: npm

## Build & Test

```bash
npm run build        # Build the project
npm test             # Run all tests
npm run test:unit    # Unit tests only
npm run test:int     # Integration tests only
npm run lint         # Lint check
npm run lint:fix     # Auto-fix lint issues
```

## Research Database Access

The ruvnet-research database is the source of truth for what works and what doesn't. Query it before building any module that overlaps with the ruvnet ecosystem:

```bash
# Check if a component is genuine or facade
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\"SELECT f.category, f.severity, f.description FROM findings f JOIN files fi ON f.file_id = fi.id WHERE fi.relative_path LIKE '%COMPONENT_NAME%' AND f.category IN ('GENUINE','FACADE') LIMIT 10\").all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"

# Find working implementations to reference
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\"SELECT s.name, s.kind, s.signature, fi.relative_path, p.name as pkg FROM symbols s JOIN files fi ON s.file_id = fi.id JOIN packages p ON fi.package_id = p.id WHERE s.name LIKE '%SYMBOL_NAME%' ORDER BY fi.depth DESC LIMIT 10\").all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

Full tutorial: `docs/tutorials/agent-db-tutorial.md`

## Development Workflow

1. **Before building a module**: Query the research DB for related genuine implementations
2. **Reference, don't copy**: Use ruvnet source as reference, rewrite cleanly with proper typing
3. **Test first**: Write failing tests before implementation (TDD London School)
4. **Integration early**: Wire modules together as soon as they have stable interfaces
5. **Validate claims**: Any performance claim must have a reproducible benchmark

## Security Rules

- NEVER hardcode API keys, secrets, or credentials in source files
- NEVER commit .env files
- Validate all user input at system boundaries
- Sanitize file paths to prevent directory traversal (use the proven pattern from agentdb's path-security)
- Use atomic writes for any file persistence

## Key Research Domains (Priority Order)

These are the domains from the research that matter most for this project:

1. **memory-and-learning** — 73% coverage, most genuine code lives here
2. **model-routing** — 100% coverage, well-understood
3. **hook-pipeline** — 100% coverage, well-understood
4. **process-spawning** — 100% coverage, well-understood
5. **swarm-coordination** — 47% coverage, significant facades to avoid
6. **agent-lifecycle** — 44% coverage, needs careful extraction
7. **agentdb-integration** — 62% coverage, core dependency
8. **vector-search** — via ruvector, heavily facade'd — rebuild from genuine HNSW core only
