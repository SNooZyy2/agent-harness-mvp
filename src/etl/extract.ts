import type Database from 'better-sqlite3';

/**
 * ETL Extract (ADR-008 Part 5).
 *
 * Extracts trajectory data from research.db by joining
 * sessions → file_reads → files → findings with weighted severity scoring.
 *
 * Severity weights: CRITICAL=4, HIGH=3, MEDIUM=2, LOW/INFO=1
 * Quality: sum(weighted_severity) / file_count / 4.0, clamped to [0, 1]
 */

export interface ExtractedStep {
  readonly filePath: string;
  readonly fileSize: number;
  readonly depth: string;
  readonly linesRead: number;
  readonly findingCount: number;
  readonly weightedSeverity: number;
  readonly categories: ReadonlyArray<string>;
  readonly maxSeverityWeight: number;
}

export interface ExtractedTrajectory {
  readonly sessionId: number;
  readonly sessionName: string;
  readonly taskDescription: string;
  readonly steps: ReadonlyArray<ExtractedStep>;
  readonly quality: number;
}

/**
 * Extract trajectories from a research.db database.
 * The database is opened read-only; no mutations are made.
 */
export function extractTrajectories(db: Database.Database): ExtractedTrajectory[] {
  // Get sessions that have file reads and a non-empty focus
  const sessions = db.prepare(`
    SELECT s.id, s.name, s.focus
    FROM sessions s
    WHERE s.focus IS NOT NULL AND s.focus != ''
      AND EXISTS (SELECT 1 FROM file_reads fr WHERE fr.session_id = s.id)
    ORDER BY s.id
  `).all() as Array<{ id: number; name: string; focus: string }>;

  const stepsQuery = db.prepare(`
    SELECT
      f.relative_path,
      f.loc,
      fr.depth,
      fr.lines_read,
      COUNT(fi.id) as finding_count,
      COALESCE(SUM(CASE
        WHEN fi.severity = 'CRITICAL' THEN 4
        WHEN fi.severity = 'HIGH' THEN 3
        WHEN fi.severity = 'MEDIUM' THEN 2
        WHEN fi.severity IS NOT NULL THEN 1
        ELSE 0
      END), 0) as weighted_severity,
      COALESCE(MAX(CASE
        WHEN fi.severity = 'CRITICAL' THEN 4
        WHEN fi.severity = 'HIGH' THEN 3
        WHEN fi.severity = 'MEDIUM' THEN 2
        WHEN fi.severity IS NOT NULL THEN 1
        ELSE 0
      END), 0) as max_severity_weight,
      GROUP_CONCAT(DISTINCT fi.category) as categories
    FROM file_reads fr
    JOIN files f ON fr.file_id = f.id
    LEFT JOIN findings fi ON fi.file_id = fr.file_id AND fi.session_id = fr.session_id
    WHERE fr.session_id = ?
    GROUP BY fr.file_id
  `);

  const trajectories: ExtractedTrajectory[] = [];

  for (const session of sessions) {
    const rows = stepsQuery.all(session.id) as Array<{
      relative_path: string;
      loc: number | null;
      depth: string | null;
      lines_read: number | null;
      finding_count: number;
      weighted_severity: number | null;
      max_severity_weight: number | null;
      categories: string | null;
    }>;

    if (rows.length === 0) continue;

    const steps: ExtractedStep[] = rows.map(r => ({
      filePath: r.relative_path,
      fileSize: r.loc ?? 0,
      depth: r.depth ?? 'SURFACE',
      linesRead: r.lines_read ?? 0,
      findingCount: r.finding_count,
      weightedSeverity: r.weighted_severity ?? 0,
      maxSeverityWeight: r.max_severity_weight ?? 0,
      categories: r.categories ? r.categories.split(',') : [],
    }));

    // Quality = sum(weighted_severity) / file_count / 4.0, clamped to [0, 1]
    const totalWeightedSeverity = steps.reduce((sum, s) => sum + s.weightedSeverity, 0);
    const rawQuality = totalWeightedSeverity / rows.length / 4.0;
    const quality = Math.min(1.0, Math.max(0.0, rawQuality));

    trajectories.push({
      sessionId: session.id,
      sessionName: session.name,
      taskDescription: session.focus,
      steps,
      quality,
    });
  }

  return trajectories;
}
