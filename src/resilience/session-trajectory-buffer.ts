/**
 * Session Trajectory Buffer (ADR-007 Part 3, Layer 2).
 *
 * Buffers trajectories per-session in memory. Only submits to SONA
 * when session-level quality >= threshold (default 0.5).
 * Enables quarantine: discard pending trajectories for bad sessions.
 */

interface BufferedTrajectory {
  readonly activations: number[];
  readonly quality: number;
}

interface SonaEngineLike {
  beginTrajectory(activations: number[]): number;
  endTrajectory(trajId: number, quality: number): void;
}

const DEFAULT_QUALITY_THRESHOLD = 0.5;

export class SessionTrajectoryBuffer {
  private readonly buffers = new Map<string, BufferedTrajectory[]>();
  private readonly qualityThreshold: number;

  constructor(qualityThreshold = DEFAULT_QUALITY_THRESHOLD) {
    this.qualityThreshold = qualityThreshold;
  }

  /** Buffer a trajectory for later submission. */
  record(sessionId: string, activations: number[], quality: number): void {
    if (!this.buffers.has(sessionId)) {
      this.buffers.set(sessionId, []);
    }
    this.buffers.get(sessionId)!.push({ activations, quality });
  }

  /**
   * Flush a session's trajectories to SONA if quality >= threshold.
   * Returns the number of trajectories submitted.
   */
  flush(sessionId: string, sona: SonaEngineLike): number {
    const trajectories = this.buffers.get(sessionId) ?? [];
    if (trajectories.length === 0) {
      this.buffers.delete(sessionId);
      return 0;
    }

    const avgQuality = trajectories.reduce((s, t) => s + t.quality, 0) / trajectories.length;

    let submitted = 0;
    if (avgQuality >= this.qualityThreshold) {
      for (const t of trajectories) {
        try {
          const trajId = sona.beginTrajectory(t.activations);
          sona.endTrajectory(trajId, t.quality);
          submitted++;
        } catch {
          // Individual trajectory failure is non-fatal
        }
      }
    }

    this.buffers.delete(sessionId);
    return submitted;
  }

  /** Quarantine a session: discard all pending trajectories. */
  quarantine(sessionId: string): number {
    const count = this.buffers.get(sessionId)?.length ?? 0;
    this.buffers.delete(sessionId);
    return count;
  }

  /** Get the number of buffered trajectories for a session. */
  getBufferedCount(sessionId: string): number {
    return this.buffers.get(sessionId)?.length ?? 0;
  }

  /** Get all active session IDs. */
  getActiveSessions(): ReadonlyArray<string> {
    return [...this.buffers.keys()];
  }
}
