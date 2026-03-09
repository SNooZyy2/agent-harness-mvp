export interface BufferedTrajectory {
  readonly quality: number;
  readonly description: string;
}

interface FlushResult {
  readonly submitted: number;
  readonly discarded: number;
  readonly trajectories: readonly BufferedTrajectory[];
}

/**
 * SessionTrajectoryBuffer — quality-gated aggregation (ADR-007 Part 5).
 *
 * Trajectories are recorded locally per session. At session end, only
 * submitted to SONA if average quality ≥ threshold. This prevents bad
 * sessions from contaminating learning state.
 */
export class SessionTrajectoryBuffer {
  private readonly buffers = new Map<string, BufferedTrajectory[]>();

  record(sessionId: string, trajectory: BufferedTrajectory): void {
    let buf = this.buffers.get(sessionId);
    if (!buf) {
      buf = [];
      this.buffers.set(sessionId, buf);
    }
    buf.push(trajectory);
  }

  flush(sessionId: string, qualityThreshold: number): FlushResult {
    const trajectories = this.buffers.get(sessionId) ?? [];
    this.buffers.delete(sessionId);

    if (trajectories.length === 0) {
      return { submitted: 0, discarded: 0, trajectories: [] };
    }

    const avgQuality = trajectories.reduce((s, t) => s + t.quality, 0) / trajectories.length;

    if (avgQuality >= qualityThreshold) {
      return { submitted: trajectories.length, discarded: 0, trajectories };
    }

    return { submitted: 0, discarded: trajectories.length, trajectories: [] };
  }

  quarantine(sessionId: string): number {
    const count = this.buffers.get(sessionId)?.length ?? 0;
    this.buffers.delete(sessionId);
    return count;
  }

  getCount(sessionId: string): number {
    return this.buffers.get(sessionId)?.length ?? 0;
  }

  getSessionIds(): string[] {
    return [...this.buffers.keys()];
  }
}
