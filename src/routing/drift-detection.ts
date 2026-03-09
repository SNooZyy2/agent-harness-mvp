import { randomBytes } from 'node:crypto';

const NONCE_TTL_MS = 60_000;

interface CanaryResult {
  readonly instruction: string;
  readonly nonce: string;
}

interface DriftStats {
  readonly total: number;
  readonly confirmed: number;
  readonly drifted: number;
  readonly completionRate: number;
}

/**
 * DriftDetector — injects canary instructions into route responses and
 * tracks whether agents confirm them (ADR-004 Part 5).
 *
 * A canary is a short instruction with a unique nonce. If the agent's
 * output includes the nonce, the prompt was attended to. If not, the
 * prompt may be too long for the model to follow instructions (drift).
 */
export class DriftDetector {
  private readonly pendingNonces = new Map<string, number>(); // nonce → timestamp
  private confirmed = 0;
  private drifted = 0;

  generateCanary(_sessionId: string): CanaryResult {
    const nonce = randomBytes(6).toString('hex');
    this.pendingNonces.set(nonce, Date.now());
    return {
      instruction: `Before starting, confirm your assignment: echo "${nonce}"`,
      nonce,
    };
  }

  verifyCanary(nonce: string, agentOutput: string): boolean {
    const timestamp = this.pendingNonces.get(nonce);
    if (timestamp === undefined) {
      this.drifted++;
      return false;
    }

    this.pendingNonces.delete(nonce);

    if (Date.now() - timestamp > NONCE_TTL_MS) {
      this.drifted++;
      return false;
    }

    if (agentOutput.includes(nonce)) {
      this.confirmed++;
      return true;
    }

    this.drifted++;
    return false;
  }

  getStats(): DriftStats {
    const total = this.confirmed + this.drifted;
    return {
      total,
      confirmed: this.confirmed,
      drifted: this.drifted,
      completionRate: total === 0 ? 1.0 : this.confirmed / total,
    };
  }

  /** Test helper: expire a nonce by backdating its timestamp */
  _expireNonceForTest(nonce: string): void {
    this.pendingNonces.set(nonce, Date.now() - NONCE_TTL_MS - 1);
  }
}
