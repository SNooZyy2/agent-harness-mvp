/**
 * CircuitBreaker — per-component failure detection (ADR-007 Part 1).
 *
 * States: closed → open → half-open → closed
 * Config: 5 failures/60s → open, 30s reset, 3 successes → close
 * Half-open allows only 10% of requests as probes (ADR-007 §K33).
 */

type BreakerState = 'closed' | 'open' | 'half-open';

const FAILURE_THRESHOLD = 5;
const FAILURE_WINDOW_MS = 60_000;
const RESET_TIMEOUT_MS = 30_000;
const SUCCESS_THRESHOLD = 3;
const HALF_OPEN_REQUEST_PERCENTAGE = 0.1;

export class CircuitBreaker {
  readonly name: string;
  private _state: BreakerState = 'closed';
  private failures: number[] = [];
  private halfOpenSuccesses = 0;
  private openedAt = 0;
  private halfOpenRequestCount = 0;

  constructor(name: string) {
    this.name = name;
  }

  get state(): BreakerState { return this._state; }

  allowRequest(): boolean {
    if (this._state === 'closed') return true;

    if (this._state === 'open') {
      const elapsed = Date.now() - this.openedAt;
      if (elapsed >= RESET_TIMEOUT_MS) {
        this._state = 'half-open';
        this.halfOpenSuccesses = 0;
        this.halfOpenRequestCount = 0;
        return true;
      }
      return false;
    }

    // half-open: allow only 10% of requests as probes (ADR-007)
    this.halfOpenRequestCount++;
    return Math.random() < HALF_OPEN_REQUEST_PERCENTAGE || this.halfOpenRequestCount <= 1;
  }

  recordSuccess(): void {
    if (this._state === 'half-open') {
      this.halfOpenSuccesses++;
      if (this.halfOpenSuccesses >= SUCCESS_THRESHOLD) {
        this._state = 'closed';
        this.failures = [];
      }
    }
  }

  recordFailure(): void {
    const now = Date.now();

    if (this._state === 'half-open') {
      this._state = 'open';
      this.openedAt = now;
      return;
    }

    // Sliding window: remove failures outside the window
    this.failures = this.failures.filter(t => now - t < FAILURE_WINDOW_MS);
    this.failures.push(now);

    if (this.failures.length >= FAILURE_THRESHOLD) {
      this._state = 'open';
      this.openedAt = now;
    }
  }
}
