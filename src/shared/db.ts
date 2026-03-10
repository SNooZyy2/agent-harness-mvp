import Database from 'better-sqlite3';
import type { HarnessDb } from './types.js';
export type { HarnessDb } from './types.js';

/**
 * Phase 1 schema for harness.db (ADR-001, ADR-003, ADR-004).
 * All learning table schemas follow ADR-003 as the authoritative source.
 */
const SCHEMA_SQL = `
-- ADR-003: SONA trajectory recording
CREATE TABLE IF NOT EXISTS sona_trajectories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trajectory_id INTEGER NOT NULL DEFAULT 0,
  session_id INTEGER,
  task_description TEXT NOT NULL,
  model TEXT NOT NULL,
  quality REAL NOT NULL CHECK(quality >= 0.0 AND quality <= 1.0),
  outcome TEXT NOT NULL DEFAULT 'success',
  source TEXT NOT NULL DEFAULT 'live',
  duration_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ADR-003: Pattern clustering state (schema per ADR-003 §harness.db)
CREATE TABLE IF NOT EXISTS sona_patterns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern_id INTEGER NOT NULL UNIQUE,
  centroid BLOB NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.5,
  success_count INTEGER DEFAULT 0,
  label TEXT,
  last_updated INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- ADR-003: Routing decisions for divergence tracking (includes quality for audit/replay)
CREATE TABLE IF NOT EXISTS routing_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trajectory_id INTEGER REFERENCES sona_trajectories(id),
  session_id INTEGER,
  recommended_model TEXT NOT NULL,
  actual_model TEXT NOT NULL,
  quality REAL,
  confidence REAL NOT NULL,
  basis TEXT NOT NULL DEFAULT 'fallback',
  diverged INTEGER NOT NULL DEFAULT 0,
  is_shadow INTEGER NOT NULL DEFAULT 0,
  timestamp INTEGER NOT NULL
);

-- ADR-003: EWC state (single-row, schema per ADR-003 §harness.db)
CREATE TABLE IF NOT EXISTS ewc_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  fisher_diagonal BLOB,
  parameter_means BLOB,
  task_count INTEGER DEFAULT 0,
  last_consolidated INTEGER
);

-- ADR-004: Routing divergence tracking
CREATE TABLE IF NOT EXISTS routing_divergences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  task_category TEXT NOT NULL DEFAULT '',
  recommended_model TEXT NOT NULL,
  actual_model TEXT NOT NULL,
  outcome TEXT NOT NULL,
  quality REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ADR-001: HNSW index snapshot
CREATE TABLE IF NOT EXISTS hnsw_snapshot (
  id INTEGER PRIMARY KEY,
  index_data BLOB NOT NULL,
  vector_count INTEGER,
  dimensions INTEGER DEFAULT 384,
  snapshot_timestamp TEXT NOT NULL
);

-- ADR-001: Harness metrics (append-only)
CREATE TABLE IF NOT EXISTS harness_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER,
  metric_name TEXT NOT NULL,
  metric_value REAL,
  metadata TEXT,
  timestamp TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ADR-001: Generic key-value bookkeeping
CREATE TABLE IF NOT EXISTS metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ADR-002 Part 4: File access recording for record hook
CREATE TABLE IF NOT EXISTS file_access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  access_type TEXT NOT NULL CHECK(access_type IN ('read', 'write')),
  timestamp TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ADR-006 Part 3: Symbol index for code intelligence
-- NOTE: ADR-006 D3 specifies symbols in research.db with FK to files(id).
-- The harness indexes its OWN codebase (not ruvnet repos), so research.db's
-- files table is unavailable. Symbols live in harness.db with file_path TEXT
-- instead of file_id INTEGER. See docs/adrs-final/ADR-006-AMENDMENTS.md.
CREATE TABLE IF NOT EXISTS symbols (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path TEXT NOT NULL,
  name TEXT NOT NULL,
  qualified_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  signature TEXT,
  parent_name TEXT,
  UNIQUE(file_path, qualified_name, kind)
);
CREATE INDEX IF NOT EXISTS idx_symbols_file_path ON symbols(file_path);
CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);
CREATE INDEX IF NOT EXISTS idx_symbols_kind ON symbols(kind);
CREATE INDEX IF NOT EXISTS idx_symbols_qualified_name ON symbols(qualified_name);

-- ADR-006 Part 4: Import extraction for cross-boundary tracking
CREATE TABLE IF NOT EXISTS symbol_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path TEXT NOT NULL,
  imported_name TEXT NOT NULL,
  source_module TEXT NOT NULL,
  is_external INTEGER NOT NULL DEFAULT 0,
  line_number INTEGER,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_namespace INTEGER NOT NULL DEFAULT 0,
  UNIQUE(file_path, imported_name, source_module)
);
CREATE INDEX IF NOT EXISTS idx_symbol_imports_file ON symbol_imports(file_path);
CREATE INDEX IF NOT EXISTS idx_symbol_imports_source ON symbol_imports(source_module);

-- ADR-006 Part 5: File dependency graph from import resolution
CREATE TABLE IF NOT EXISTS file_dependencies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_path TEXT NOT NULL,
  target_path TEXT NOT NULL,
  relationship TEXT NOT NULL DEFAULT 'imports',
  evidence TEXT,
  UNIQUE(source_path, target_path, relationship)
);
CREATE INDEX IF NOT EXISTS idx_file_deps_source ON file_dependencies(source_path);
CREATE INDEX IF NOT EXISTS idx_file_deps_target ON file_dependencies(target_path);

-- ADR-005: Indexes on harness_metrics for efficient querying
CREATE INDEX IF NOT EXISTS idx_metrics_session ON harness_metrics(session_id);
CREATE INDEX IF NOT EXISTS idx_metrics_name ON harness_metrics(metric_name);
`;

export function openHarnessDb(dbPath: string): HarnessDb {
  const db = new Database(dbPath);

  // WAL mode for concurrent reads
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  // Create schema
  db.exec(SCHEMA_SQL);

  // Initialize EWC state row if not present
  db.prepare(
    'INSERT OR IGNORE INTO ewc_state (id, task_count) VALUES (1, 0)'
  ).run();

  return {
    db,
    close() {
      db.close();
    },
    getTrajectoryCount() {
      const row = db.prepare('SELECT COUNT(*) as cnt FROM sona_trajectories').get() as { cnt: number };
      return row.cnt;
    },
    getPatternCount() {
      const row = db.prepare('SELECT COUNT(*) as cnt FROM sona_patterns').get() as { cnt: number };
      return row.cnt;
    },
  };
}
