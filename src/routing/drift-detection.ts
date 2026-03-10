/**
 * Drift Detection (ADR-004 Part 5).
 *
 * Injects a canary instruction into route responses. If the agent confirms
 * the canary, routing advice was followed. If not, drift is detected.
 *
 * Canary text: "Before starting work, confirm your assignment by stating
 * the file path and target depth" with a unique nonce.
 * TTL: 60 seconds per nonce.
 */

const NONCE_TTL_MS = 60_000;

interface PendingCanary {
  readonly nonce: string;
  readonly expiresAt: number;
  readonly taskDescription: string;
}

interface DriftStats {
  readonly total: number;
  readonly confirmed: number;
  readonly drifted: number;
  readonly completionRate: number;
}

export class DriftDetector {
  private readonly pending = new Map<string, PendingCanary>();
  private total = 0;
  private confirmed = 0;
  private drifted = 0;

  /** Generate a canary instruction to inject into a route response. */
  createCanary(taskDescription: string): { nonce: string; instruction: string } {
    const nonce = this.generateNonce();
    this.pending.set(nonce, {
      nonce,
      expiresAt: Date.now() + NONCE_TTL_MS,
      taskDescription,
    });
    this.evictExpired();

    return {
      nonce,
      instruction: `Before starting work, confirm your assignment by stating the file path and target depth [nonce:${nonce}]`,
    };
  }

  /** Verify a canary nonce was confirmed by the agent. */
  verifyCanary(nonce: string): 'confirmed' | 'drifted' | 'unknown' {
    const canary = this.pending.get(nonce);
    if (!canary) return 'unknown';

    this.pending.delete(nonce);
    this.total++;

    if (Date.now() > canary.expiresAt) {
      this.drifted++;
      return 'drifted';
    }

    this.confirmed++;
    return 'confirmed';
  }

  getStats(): DriftStats {
    this.evictExpired();
    return {
      total: this.total,
      confirmed: this.confirmed,
      drifted: this.drifted,
      completionRate: this.total > 0 ? this.confirmed / this.total : 0,
    };
  }

  private generateNonce(): string {
    const bytes = new Uint8Array(8);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [nonce, canary] of this.pending) {
      if (now > canary.expiresAt) {
        this.pending.delete(nonce);
        this.total++;
        this.drifted++;
      }
    }
  }
}
