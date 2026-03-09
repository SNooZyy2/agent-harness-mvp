# Research Database Tutorial for Agents

**DB path**: `/home/snoozyy/ruvnet-research/db/research.db`
**Engine**: SQLite via `better-sqlite3` (available at `~/node_modules/`)

This database contains a comprehensive analysis of the ruvnet multi-repo ecosystem: **18,400+ files**, **13,000+ findings**, **132,000+ symbols**, **2,200+ cross-file dependencies** across 12 packages and 19 research domains.

---

## 1. What's In the Database?

### Core Tables

| Table | Rows | What it holds |
|-------|------|---------------|
| `files` | 18,417 | Every source file across all repos. Path, LOC, analysis depth, last read date. |
| `findings` | 13,066 | Research findings: bugs, facades, architecture issues, quality notes. Each tagged with severity and category. |
| `symbols` | 132,674 | Extracted code symbols: functions (60K), methods (29K), structs (7K), interfaces (8K), etc. with line ranges. |
| `dependencies` | 2,281 | File-to-file dependency edges: IMPORTS, USES, EXPORTS, WRAPS, BROKEN, etc. |
| `domains` | 19 | Research domains like `memory-and-learning`, `swarm-coordination`, `ruvector`, `model-routing`. |
| `packages` | 12 | Top-level repos/packages: claude-flow-cli, agentdb, agentic-flow, ruvector, etc. |
| `sessions` | 148 | Research session history with focus descriptions. |
| `file_reads` | 2,122 | Audit trail: which files were read, when, at what depth, which line ranges. |
| `crates` | — | Rust crate metadata (name, version, type, workspace relationships). |
| `artifacts` | — | Compiled artifacts (WASM, .node binaries) with size and target triple. |
| `exclude_paths` | 39 | Glob patterns for files excluded from the priority queue. |
| `file_domains` | — | Junction: maps files to research domains. |
| `package_dependencies` | — | Package-level dependency edges (npm-dependency, bundles-copy, bridges-to, patches). |

### Pre-Built Views (Use These First)

| View | Purpose |
|------|---------|
| `smart_priority_gaps` | **Best starting point.** Relevance-tiered list of unread files. `tier_rank <= 2` = high signal. |
| `open_findings` | All CRITICAL/HIGH findings not yet followed up. Joins file path and session info. |
| `domain_coverage` | Per-domain stats: file count, LOC, depth breakdown, % covered. |
| `package_coverage` | Same but per package. |
| `analysis_coverage` | Source-only coverage (excludes tests, .d.ts). |
| `integration_hotspots` | Files tagged with 3+ domains — cross-cutting concerns. |
| `package_connectivity` | Shows ISOLATED / WEAKLY_CONNECTED / CONNECTED per package. |
| `subtree_connectivity` | Same at directory level — find disconnected islands. |
| `opaque_inventory` | WASM and .node binaries that can't be source-audited. |
| `crate_coverage` | Per-Rust-crate analysis coverage. |

### Finding Categories

| Category | Count | Meaning |
|----------|-------|---------|
| QUALITY | 3,866 | Code quality issues, inflated claims, dead code |
| ARCHITECTURE | 3,436 | Structural patterns, design decisions, layering |
| INTEGRATION | 998 | Cross-package wiring, bridge points |
| FACADE | 918 | Stub/mock implementations pretending to be real |
| GENUINE | 856 | Confirmed real, working functionality |
| PERFORMANCE | 621 | Perf characteristics, bottlenecks |
| ALGORITHM | 545 | Algorithm implementations and correctness |
| BUG | 541 | Confirmed or suspected bugs |
| TESTING | 361 | Test quality, coverage gaps |
| SECURITY | 250 | Security issues, input validation |
| INCOMPLETE | 327 | Partially implemented features |
| DOCUMENTATION | 347 | Doc quality, misleading docs |

### Severity Levels

| Severity | Count | Use when |
|----------|-------|----------|
| CRITICAL | 1,472 | Fundamental issues: facades, broken core claims, security holes |
| HIGH | 3,416 | Significant: architectural flaws, missing validation, wrong algorithms |
| MEDIUM | 3,654 | Moderate: quality issues, incomplete features, minor bugs |
| INFO | 4,524 | Observations: patterns noted, design decisions recorded |

### The 12 Packages

| Package | Base Path | Description |
|---------|-----------|-------------|
| claude-flow-cli | `~/repos/claude-flow/` | Main CLI tool for multi-agent coordination |
| agentdb | `~/node_modules/agentdb/` | Vector DB / agent memory |
| agentic-flow | `~/node_modules/agentic-flow/` | ReasoningBank, embeddings, flash attention |
| @ruvector/core | `~/node_modules/@ruvector/core/` | HNSW vector operations (JS/NAPI) |
| custom-src | `~/claude-flow-self-implemented/src/` | Self-implemented source code |
| ruvector-rust | `~/repos/ruvector` | Rust HNSW implementation |
| ruv-fann-rust | `~/repos/ruv-FANN` | Rust neural network library |
| agentic-flow-rust | `~/repos/agentic-flow` | Rust agentic-flow implementation |
| sublinear-rust | `~/repos/sublinear-time-solver` | Sublinear algorithm implementations |
| ruvector-umbrella | `~/node_modules/ruvector/` | JS umbrella package for ruvector |
| @claude-flow/guidance | `~/node_modules/@claude-flow/guidance/` | Guidance/prompt templates |
| claude-config | `~/.claude/` | Claude CLI configuration |

**Note**: `packages.base_path` stores paths with `~`. Expand in Node.js:
```js
const expanded = row.base_path.replace(/^~/, process.env.HOME);
```

### The 19 Research Domains

Domains are thematic groupings. A single file can belong to multiple domains.

**HIGH priority**: agent-lifecycle, agentic-flow, hook-pipeline, memory-and-learning, model-routing, process-spawning, ruvector, swarm-coordination, v4-gold-sweep, v4-priority, graph-neural-networks, verified-computing

**MEDIUM**: agentdb-integration, claude-flow-cli, init-and-codegen, vector-search

**LOW**: plugin-system, production-infra, transfer-system

---

## 2. How to Query

All queries use `better-sqlite3` via inline Node.js. This is the universal pattern:

```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');

// Your query here
const rows = db.prepare('SELECT * FROM domain_coverage').all();
console.log(JSON.stringify(rows, null, 2));

db.close();
"
```

### Essential Queries

#### What should I look at first?
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare('SELECT * FROM smart_priority_gaps WHERE tier_rank <= 2 LIMIT 10').all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```
Tier meanings: CONNECTED (dep to DEEP file), OWN_CODE (custom-src), PROXIMATE (3+ DEEP siblings), NEARBY (1-2 DEEP siblings), DOMAIN_ONLY (tag only).

#### Find all findings for a specific file
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  SELECT f.severity, f.category, f.description, f.line_start, f.line_end
  FROM findings f
  JOIN files fi ON f.file_id = fi.id
  WHERE fi.relative_path LIKE '%your-file-name%'
  ORDER BY f.severity
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Search symbols by name (functions, structs, interfaces)
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  SELECT s.name, s.kind, s.line_start, s.line_end, s.signature,
         fi.relative_path, p.name as package
  FROM symbols s
  JOIN files fi ON s.file_id = fi.id
  JOIN packages p ON fi.package_id = p.id
  WHERE s.name LIKE '%search_term%'
  LIMIT 20
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Get all CRITICAL/HIGH findings (unfollowed)
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare('SELECT * FROM open_findings LIMIT 20').all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Find files in a specific domain
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  SELECT f.relative_path, f.loc, f.depth, p.name as package
  FROM files f
  JOIN file_domains fd ON f.id = fd.file_id
  JOIN domains d ON fd.domain_id = d.id
  JOIN packages p ON f.package_id = p.id
  WHERE d.name = 'memory-and-learning'
  ORDER BY f.loc DESC LIMIT 20
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Trace dependencies from a file
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  SELECT sf.relative_path as source, tf.relative_path as target,
         d.relationship, d.evidence
  FROM dependencies d
  JOIN files sf ON d.source_file_id = sf.id
  JOIN files tf ON d.target_file_id = tf.id
  WHERE sf.relative_path LIKE '%your-file%'
     OR tf.relative_path LIKE '%your-file%'
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Coverage overview by package
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare('SELECT * FROM analysis_coverage').all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Find facade/stub implementations
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  SELECT fi.relative_path, f.description, f.line_start
  FROM findings f
  JOIN files fi ON f.file_id = fi.id
  WHERE f.category = 'FACADE'
  ORDER BY f.severity LIMIT 20
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

#### Recursive dependency chain (up to 5 hops)
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  WITH RECURSIVE chain AS (
    SELECT d.*, 0 as hop FROM dependencies d
    JOIN files f ON d.source_file_id = f.id
    WHERE f.relative_path LIKE '%start-file%'
    UNION ALL
    SELECT d.*, c.hop + 1 FROM dependencies d
    JOIN chain c ON d.source_file_id = c.target_file_id
    WHERE c.hop < 5
  )
  SELECT DISTINCT sf.relative_path as source, tf.relative_path as target,
         chain.relationship, chain.hop
  FROM chain
  JOIN files sf ON chain.source_file_id = sf.id
  JOIN files tf ON chain.target_file_id = tf.id
  ORDER BY chain.hop
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

---

## 3. Practical Use Cases for External Agents

You don't need to be in the ruvnet-research repo to use this DB. Any agent on this server can query it by pointing to the absolute path.

### Use Case A: "I need to understand how module X works before I modify it"

1. Search for the file and its analysis depth:
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\"SELECT f.relative_path, f.loc, f.depth, f.lines_read, p.name as pkg, p.base_path FROM files f JOIN packages p ON f.package_id = p.id WHERE f.relative_path LIKE '%module-name%'\").all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

2. If depth is DEEP or MEDIUM, pull the findings — someone already analyzed it:
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const FILE_ID = 123; // from step 1
const rows = db.prepare('SELECT severity, category, description, line_start, line_end FROM findings WHERE file_id = ? ORDER BY severity').all(FILE_ID);
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

3. Check its dependencies (what does it import? what imports it?):
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const FILE_ID = 123;
const deps = db.prepare(\`
  SELECT CASE WHEN d.source_file_id = ? THEN 'outbound' ELSE 'inbound' END as direction,
         CASE WHEN d.source_file_id = ? THEN tf.relative_path ELSE sf.relative_path END as other_file,
         d.relationship
  FROM dependencies d
  JOIN files sf ON d.source_file_id = sf.id
  JOIN files tf ON d.target_file_id = tf.id
  WHERE d.source_file_id = ? OR d.target_file_id = ?
\`).all(FILE_ID, FILE_ID, FILE_ID, FILE_ID);
console.log(JSON.stringify(deps, null, 2));
db.close();
"
```

4. Look up its symbols to understand the API surface:
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const FILE_ID = 123;
const syms = db.prepare('SELECT name, kind, line_start, line_end, signature FROM symbols WHERE file_id = ? ORDER BY line_start').all(FILE_ID);
console.log(JSON.stringify(syms, null, 2));
db.close();
"
```

### Use Case B: "I'm building a new feature and need to find related existing code"

Search by symbol name to find existing implementations:
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\`
  SELECT s.name, s.kind, s.signature, fi.relative_path, p.name as pkg,
         p.base_path, fi.depth
  FROM symbols s
  JOIN files fi ON s.file_id = fi.id
  JOIN packages p ON fi.package_id = p.id
  WHERE s.name LIKE '%vector_search%' OR s.name LIKE '%VectorSearch%'
  ORDER BY fi.depth DESC
  LIMIT 20
\`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

Check if existing implementations are real or facades:
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const FILE_ID = 456; // from symbol search
const facades = db.prepare(\"SELECT * FROM findings WHERE file_id = ? AND category = 'FACADE'\").all(FILE_ID);
console.log(facades.length ? 'WARNING: This file has facade findings:' : 'No facade findings.');
console.log(JSON.stringify(facades, null, 2));
db.close();
"
```

### Use Case C: "I need to know the real state of a domain before starting work"

```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const domain = 'swarm-coordination';
// Coverage
const cov = db.prepare('SELECT * FROM domain_coverage WHERE name = ?').get(domain);
console.log('Coverage:', JSON.stringify(cov, null, 2));
// Critical issues
const issues = db.prepare(\`
  SELECT fi.relative_path, f.severity, f.category, f.description
  FROM findings f
  JOIN files fi ON f.file_id = fi.id
  JOIN file_domains fd ON fi.id = fd.file_id
  JOIN domains d ON fd.domain_id = d.id
  WHERE d.name = ? AND f.severity IN ('CRITICAL','HIGH')
  ORDER BY f.severity LIMIT 15
\`).all(domain);
console.log('Open issues:', JSON.stringify(issues, null, 2));
db.close();
"
```

### Use Case D: "I want to write to the DB (record findings from my own analysis)"

Start a session, then insert findings:
```bash
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const today = new Date().toISOString().slice(0, 10);

// 1. Create session
const sid = db.prepare('INSERT INTO sessions (name, date, focus) VALUES (?, ?, ?)').run('external-agent-session', today, 'analyzing X').lastInsertRowid;

// 2. Find the file ID
const file = db.prepare(\"SELECT id FROM files WHERE relative_path LIKE '%target-file.ts'\").get();

// 3. Insert finding
db.prepare(\`INSERT INTO findings (file_id, session_id, severity, category, description, line_start, line_end)
  VALUES (?, ?, ?, ?, ?, ?, ?)\`).run(file.id, sid, 'HIGH', 'BUG', 'Description of what you found', 42, 55);

// 4. Record that you read the file
db.prepare(\`INSERT INTO file_reads (file_id, session_id, depth, lines_read, line_ranges, notes)
  VALUES (?, ?, ?, ?, ?, ?)\`).run(file.id, sid, 'DEEP', 200, '1-200', 'Read during external analysis');

// 5. Update file metadata
db.prepare('UPDATE files SET depth = ?, lines_read = lines_read + ?, last_read_date = ? WHERE id = ?').run('DEEP', 200, today, file.id);

console.log('Session', sid, '- finding inserted for file', file.id);
db.close();
"
```

---

## Schema Gotchas (Read This Before Writing Queries)

These will save you from SQL errors:

| Trap | Correct |
|------|---------|
| `files` LOC column | `loc` (NOT `total_lines`) |
| `file_reads` columns | `file_id, session_id, depth, lines_read, line_ranges, notes` (NO `depth_achieved` or `date`) |
| `findings` columns | `file_id, session_id, line_start, line_end, severity, category, description, followed_up` (NO `evidence` or `line_ref`) |
| `file_domains` columns | `file_id, domain_id` only (NO `relevance_score`) |
| String literals in SQL | Use single quotes `'CRITICAL'` not double quotes `"CRITICAL"` |
| Dates | Compute in JS: `new Date().toISOString().slice(0,10)` then pass as parameter |
| `base_path` tilde | Expand: `.replace(/^~/, process.env.HOME)` |
| Escaping in `node -e` | Use `\\`` for template literals or `\\\"` for inner double quotes |

---

## Quick Reference Card

```bash
# What's unread and important?
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare('SELECT * FROM smart_priority_gaps WHERE tier_rank<=2 LIMIT 10').all(),null,2)); db.close()"

# Domain coverage at a glance
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare('SELECT * FROM domain_coverage').all(),null,2)); db.close()"

# Open critical/high findings
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare('SELECT * FROM open_findings LIMIT 20').all(),null,2)); db.close()"

# Search symbols
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare(\"SELECT s.name,s.kind,s.signature,f.relative_path FROM symbols s JOIN files f ON s.file_id=f.id WHERE s.name LIKE '%TERM%' LIMIT 20\").all(),null,2)); db.close()"

# Find file by name
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare(\"SELECT id,relative_path,loc,depth FROM files WHERE relative_path LIKE '%NAME%' LIMIT 10\").all(),null,2)); db.close()"

# Package connectivity
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare('SELECT * FROM package_connectivity').all(),null,2)); db.close()"

# Integration hotspots (files touching 3+ domains)
node -e "const db=require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db'); console.log(JSON.stringify(db.prepare('SELECT * FROM integration_hotspots LIMIT 15').all(),null,2)); db.close()"
```
