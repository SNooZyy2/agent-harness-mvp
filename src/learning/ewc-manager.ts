import type { HarnessDb } from '../shared/types.js';
import { randomUUID } from 'node:crypto';

/**
 * EWC (Elastic Weight Consolidation) manager — prevents catastrophic forgetting
 * when SONA learns new task types (ADR-008 Phase 2).
 *
 * Maintains Fisher Information snapshots that penalize weight updates
 * that would destroy previously learned knowledge.
 */

export interface EwcConfig {
  readonly lambda: number;              // EWC strength, default 0.4
  readonly trajectoryThreshold: number; // compute Fisher after N trajectories, default 50
  readonly maxSnapshots: number;        // max Fisher snapshots to retain, default 5
}

export interface FisherSnapshot {
  readonly id: string;
  readonly weights: Float64Array;
  readonly fisherDiagonal: Float64Array;
  readonly trajectoryCount: number;
  readonly createdAt: string;
}

export interface EwcManagerLike {
  onTrajectoryComplete(weights: number[]): void;
  computePenalty(currentWeights: number[], proposedWeights: number[]): number;
  applyRegularizedUpdate(currentWeights: number[], gradients: number[], learningRate: number): number[];
  save(db: HarnessDb): void;
  load(db: HarnessDb): void;
  getStats(): { snapshotCount: number; totalTrajectories: number; lastSnapshotAt: string | null };
}

const DEFAULT_CONFIG: EwcConfig = {
  lambda: 0.4,
  trajectoryThreshold: 50,
  maxSnapshots: 5,
};

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS ewc_snapshots (
  id TEXT PRIMARY KEY,
  weights BLOB NOT NULL,
  fisher_diagonal BLOB NOT NULL,
  trajectory_count INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);`;

export class EwcManager implements EwcManagerLike {
  private readonly config: EwcConfig;
  private snapshots: FisherSnapshot[] = [];
  private trajectoryBuffer: number[][] = [];
  private totalTrajectories = 0;

  constructor(config?: Partial<EwcConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  onTrajectoryComplete(weights: number[]): void {
    this.totalTrajectories++;
    this.trajectoryBuffer.push([...weights]);

    if (this.trajectoryBuffer.length >= this.config.trajectoryThreshold) {
      this.createSnapshot();
    }
  }

  computePenalty(currentWeights: number[], proposedWeights: number[]): number {
    if (this.snapshots.length === 0) return 0;

    let totalPenalty = 0;
    for (const snapshot of this.snapshots) {
      const len = Math.min(proposedWeights.length, snapshot.weights.length, currentWeights.length);
      for (let i = 0; i < len; i++) {
        const diff = proposedWeights[i]! - snapshot.weights[i]!;
        totalPenalty += snapshot.fisherDiagonal[i]! * diff * diff;
      }
    }

    return (this.config.lambda / 2) * totalPenalty;
  }

  applyRegularizedUpdate(
    currentWeights: number[],
    gradients: number[],
    learningRate: number,
  ): number[] {
    const result = new Array<number>(currentWeights.length);

    for (let i = 0; i < currentWeights.length; i++) {
      let ewcGrad = 0;
      for (const snapshot of this.snapshots) {
        if (i < snapshot.weights.length) {
          ewcGrad += snapshot.fisherDiagonal[i]! * (currentWeights[i]! - snapshot.weights[i]!);
        }
      }
      result[i] = currentWeights[i]! - learningRate * (gradients[i]! + this.config.lambda * ewcGrad);
    }

    return result;
  }

  save(db: HarnessDb): void {
    db.db.exec(CREATE_TABLE_SQL);

    const deleteStmt = db.db.prepare('DELETE FROM ewc_snapshots');
    const insertStmt = db.db.prepare(
      'INSERT INTO ewc_snapshots (id, weights, fisher_diagonal, trajectory_count, created_at) VALUES (?, ?, ?, ?, ?)',
    );

    db.db.transaction(() => {
      deleteStmt.run();
      for (const snapshot of this.snapshots) {
        insertStmt.run(
          snapshot.id,
          Buffer.from(snapshot.weights.buffer, snapshot.weights.byteOffset, snapshot.weights.byteLength),
          Buffer.from(snapshot.fisherDiagonal.buffer, snapshot.fisherDiagonal.byteOffset, snapshot.fisherDiagonal.byteLength),
          snapshot.trajectoryCount,
          snapshot.createdAt,
        );
      }
    })();
  }

  load(db: HarnessDb): void {
    db.db.exec(CREATE_TABLE_SQL);

    const rows = db.db.prepare(
      'SELECT id, weights, fisher_diagonal, trajectory_count, created_at FROM ewc_snapshots ORDER BY created_at ASC',
    ).all() as Array<{
      id: string;
      weights: Buffer;
      fisher_diagonal: Buffer;
      trajectory_count: number;
      created_at: string;
    }>;

    this.snapshots = rows.map((row) => ({
      id: row.id,
      weights: new Float64Array(
        row.weights.buffer.slice(row.weights.byteOffset, row.weights.byteOffset + row.weights.byteLength),
      ),
      fisherDiagonal: new Float64Array(
        row.fisher_diagonal.buffer.slice(
          row.fisher_diagonal.byteOffset,
          row.fisher_diagonal.byteOffset + row.fisher_diagonal.byteLength,
        ),
      ),
      trajectoryCount: row.trajectory_count,
      createdAt: row.created_at,
    }));
  }

  getStats(): { snapshotCount: number; totalTrajectories: number; lastSnapshotAt: string | null } {
    const lastSnapshot = this.snapshots.length > 0
      ? this.snapshots[this.snapshots.length - 1]!.createdAt
      : null;

    return {
      snapshotCount: this.snapshots.length,
      totalTrajectories: this.totalTrajectories,
      lastSnapshotAt: lastSnapshot,
    };
  }

  private createSnapshot(): void {
    const buffer = this.trajectoryBuffer;
    const dims = buffer[0]?.length ?? 0;

    // Compute mean weights (parameter means at snapshot time)
    const meanWeights = new Float64Array(dims);
    for (const weights of buffer) {
      for (let i = 0; i < dims; i++) {
        meanWeights[i] += weights[i]!;
      }
    }
    for (let i = 0; i < dims; i++) {
      meanWeights[i] /= buffer.length;
    }

    // Compute Fisher diagonal: F_i = E[(delta_i)^2]
    // Approximate gradients from weight differences between consecutive updates
    const fisherDiagonal = new Float64Array(dims);
    if (buffer.length >= 2) {
      let gradCount = 0;
      for (let t = 1; t < buffer.length; t++) {
        for (let i = 0; i < dims; i++) {
          const grad = buffer[t]![i]! - buffer[t - 1]![i]!;
          fisherDiagonal[i] += grad * grad;
        }
        gradCount++;
      }
      if (gradCount > 0) {
        for (let i = 0; i < dims; i++) {
          fisherDiagonal[i] /= gradCount;
        }
      }
    }

    const snapshot: FisherSnapshot = {
      id: randomUUID(),
      weights: meanWeights,
      fisherDiagonal,
      trajectoryCount: this.totalTrajectories,
      createdAt: new Date().toISOString(),
    };

    this.snapshots.push(snapshot);

    // FIFO eviction
    while (this.snapshots.length > this.config.maxSnapshots) {
      this.snapshots.shift();
    }

    // Clear buffer for next period
    this.trajectoryBuffer = [];
  }
}
