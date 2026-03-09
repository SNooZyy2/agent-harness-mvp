import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { extractTrajectories, type ExtractedTrajectory } from '../../src/etl/extract.js';

/**
 * Tests for ETL Extract (ADR-008 Part 5).
 * Uses an in-memory SQLite DB with research.db schema populated with test data.
 */

function createResearchDb(): Database.Database {
  const db = new Database(':memory:');

  db.exec(`
    CREATE TABLE sessions (
      id INTEGER PRIMARY KEY,
      name TEXT,
      date TEXT,
      focus TEXT,
      agent_count INTEGER,
      notes TEXT
    );

    CREATE TABLE files (
      id INTEGER PRIMARY KEY,
      package_id INTEGER,
      relative_path TEXT,
      loc INTEGER,
      depth TEXT,
      lines_read INTEGER,
      last_read_date TEXT,
      notes TEXT,
      file_type TEXT,
      knowability TEXT
    );

    CREATE TABLE file_reads (
      id INTEGER PRIMARY KEY,
      file_id INTEGER,
      session_id INTEGER,
      depth TEXT,
      lines_read INTEGER,
      line_ranges TEXT,
      notes TEXT
    );

    CREATE TABLE findings (
      id INTEGER PRIMARY KEY,
      file_id INTEGER,
      session_id INTEGER,
      line_start INTEGER,
      line_end INTEGER,
      severity TEXT,
      category TEXT,
      description TEXT,
      followed_up INTEGER
    );
  `);

  return db;
}

function seedBasicData(db: Database.Database): void {
  // Session with findings
  db.prepare('INSERT INTO sessions (id, name, focus) VALUES (?, ?, ?)').run(
    1, 'S1-analysis', 'Analyze security vulnerabilities'
  );

  // Files
  db.prepare('INSERT INTO files (id, relative_path, loc) VALUES (?, ?, ?)').run(
    10, 'src/auth.ts', 500
  );
  db.prepare('INSERT INTO files (id, relative_path, loc) VALUES (?, ?, ?)').run(
    11, 'src/utils.ts', 200
  );

  // File reads for session 1
  db.prepare('INSERT INTO file_reads (file_id, session_id, depth, lines_read) VALUES (?, ?, ?, ?)').run(
    10, 1, 'DEEP', 400
  );
  db.prepare('INSERT INTO file_reads (file_id, session_id, depth, lines_read) VALUES (?, ?, ?, ?)').run(
    11, 1, 'SURFACE', 50
  );

  // Findings for file 10 in session 1
  db.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(
    10, 1, 'CRITICAL', 'SECURITY', 'SQL injection in auth handler'
  );
  db.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(
    10, 1, 'HIGH', 'SECURITY', 'Missing input validation'
  );
}

describe('ETL Extract (ADR-008 Part 5)', () => {
  let researchDb: Database.Database;

  beforeEach(() => {
    researchDb = createResearchDb();
  });

  afterEach(() => {
    researchDb.close();
  });

  describe('trajectory extraction', () => {
    it('extracts trajectories from sessions with file reads', () => {
      seedBasicData(researchDb);

      const trajectories = extractTrajectories(researchDb);

      expect(trajectories.length).toBeGreaterThanOrEqual(1);
      expect(trajectories[0].taskDescription).toBe('Analyze security vulnerabilities');
      expect(trajectories[0].sessionId).toBe(1);
    });

    it('includes steps from file reads', () => {
      seedBasicData(researchDb);

      const trajectories = extractTrajectories(researchDb);
      const traj = trajectories[0];

      expect(traj.steps.length).toBe(2);
      expect(traj.steps[0].filePath).toBe('src/auth.ts');
      expect(traj.steps[0].depth).toBe('DEEP');
      expect(traj.steps[0].linesRead).toBe(400);
    });

    it('includes finding counts and weighted severity per step', () => {
      seedBasicData(researchDb);

      const trajectories = extractTrajectories(researchDb);
      const authStep = trajectories[0].steps.find(s => s.filePath === 'src/auth.ts');

      expect(authStep).toBeDefined();
      expect(authStep!.findingCount).toBe(2);
      // CRITICAL=4 + HIGH=3 = 7
      expect(authStep!.weightedSeverity).toBe(7);
    });

    it('computes quality as normalized weighted severity', () => {
      seedBasicData(researchDb);

      const trajectories = extractTrajectories(researchDb);

      // quality = sum(weighted_severity) / file_count / 4.0
      // file 10: (4+3)=7, file 11: 0 → total=7, files=2 → 7/2/4 = 0.875
      expect(trajectories[0].quality).toBeCloseTo(0.875, 2);
    });

    it('clamps quality to [0, 1]', () => {
      researchDb.prepare('INSERT INTO sessions (id, name, focus) VALUES (?, ?, ?)').run(
        1, 'S1', 'test'
      );
      researchDb.prepare('INSERT INTO files (id, relative_path, loc) VALUES (?, ?, ?)').run(
        10, 'src/a.ts', 100
      );
      researchDb.prepare('INSERT INTO file_reads (file_id, session_id, depth, lines_read) VALUES (?, ?, ?, ?)').run(
        10, 1, 'DEEP', 100
      );
      // 5 CRITICAL findings → 5*4=20 / 1 file / 4 = 5.0 → clamped to 1.0
      for (let i = 0; i < 5; i++) {
        researchDb.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(
          10, 1, 'CRITICAL', 'BUG', `finding ${i}`
        );
      }

      const trajectories = extractTrajectories(researchDb);
      expect(trajectories[0].quality).toBeLessThanOrEqual(1.0);
    });
  });

  describe('filtering', () => {
    it('skips sessions with no file reads', () => {
      // Session with no reads
      researchDb.prepare('INSERT INTO sessions (id, name, focus) VALUES (?, ?, ?)').run(
        1, 'empty-session', 'Setup only'
      );

      const trajectories = extractTrajectories(researchDb);
      expect(trajectories).toHaveLength(0);
    });

    it('skips sessions with null/empty focus', () => {
      researchDb.prepare('INSERT INTO sessions (id, name, focus) VALUES (?, ?, ?)').run(
        1, 'S1', null
      );
      researchDb.prepare('INSERT INTO files (id, relative_path, loc) VALUES (?, ?, ?)').run(
        10, 'src/a.ts', 100
      );
      researchDb.prepare('INSERT INTO file_reads (file_id, session_id, depth, lines_read) VALUES (?, ?, ?, ?)').run(
        10, 1, 'DEEP', 100
      );

      const trajectories = extractTrajectories(researchDb);
      expect(trajectories).toHaveLength(0);
    });
  });

  describe('severity weighting', () => {
    it('weights CRITICAL=4, HIGH=3, MEDIUM=2, LOW/INFO=1', () => {
      researchDb.prepare('INSERT INTO sessions (id, name, focus) VALUES (?, ?, ?)').run(1, 'S1', 'test');
      researchDb.prepare('INSERT INTO files (id, relative_path, loc) VALUES (?, ?, ?)').run(10, 'a.ts', 100);
      researchDb.prepare('INSERT INTO file_reads (file_id, session_id, depth, lines_read) VALUES (?, ?, ?, ?)').run(10, 1, 'DEEP', 100);

      researchDb.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(10, 1, 'CRITICAL', 'A', 'd');
      researchDb.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(10, 1, 'HIGH', 'A', 'd');
      researchDb.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(10, 1, 'MEDIUM', 'A', 'd');
      researchDb.prepare("INSERT INTO findings (file_id, session_id, severity, category, description) VALUES (?, ?, ?, ?, ?)").run(10, 1, 'INFO', 'A', 'd');

      const trajectories = extractTrajectories(researchDb);
      // CRITICAL=4 + HIGH=3 + MEDIUM=2 + INFO=1 = 10
      const step = trajectories[0].steps[0];
      expect(step.weightedSeverity).toBe(10);
    });
  });

  describe('output format', () => {
    it('returns typed ExtractedTrajectory objects', () => {
      seedBasicData(researchDb);

      const trajectories = extractTrajectories(researchDb);
      const traj: ExtractedTrajectory = trajectories[0];

      expect(traj).toHaveProperty('sessionId');
      expect(traj).toHaveProperty('taskDescription');
      expect(traj).toHaveProperty('steps');
      expect(traj).toHaveProperty('quality');
      expect(typeof traj.quality).toBe('number');
      expect(Array.isArray(traj.steps)).toBe(true);
    });

    it('handles multiple sessions', () => {
      seedBasicData(researchDb);

      // Add a second session
      researchDb.prepare('INSERT INTO sessions (id, name, focus) VALUES (?, ?, ?)').run(
        2, 'S2', 'Review code quality'
      );
      researchDb.prepare('INSERT INTO file_reads (file_id, session_id, depth, lines_read) VALUES (?, ?, ?, ?)').run(
        10, 2, 'SURFACE', 100
      );

      const trajectories = extractTrajectories(researchDb);
      expect(trajectories.length).toBe(2);
    });
  });

  describe('real research.db compatibility', () => {
    it('can extract from actual research.db if available', () => {
      const RESEARCH_DB_PATH = '/home/snoozyy/ruvnet-research/db/research.db';
      let realDb: Database.Database;
      try {
        realDb = new Database(RESEARCH_DB_PATH, { readonly: true });
      } catch {
        // Skip if research.db not available
        return;
      }

      try {
        const trajectories = extractTrajectories(realDb);
        // Should extract some trajectories from 150 sessions
        expect(trajectories.length).toBeGreaterThan(0);
        // Quality scores should be in [0, 1]
        for (const t of trajectories) {
          expect(t.quality).toBeGreaterThanOrEqual(0);
          expect(t.quality).toBeLessThanOrEqual(1);
          expect(t.taskDescription.length).toBeGreaterThan(0);
        }
      } finally {
        realDb.close();
      }
    });
  });
});
