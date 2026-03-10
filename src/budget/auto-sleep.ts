interface AutoSleepOptions {
  readonly idleTimeoutMs: number;
  readonly onSleep: () => void;
  readonly onWake: () => void;
}

/**
 * AutoSleepHandler — triggers sleep after idle timeout (ADR-005 Part 7).
 *
 * 30-minute default. On sleep: callbacks release native memory, serialize state.
 * On wake (activity after sleep): callbacks reload state lazily.
 */
export class AutoSleepHandler {
  private readonly options: AutoSleepOptions;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastActivity: number = Date.now();
  private sleeping = false;

  constructor(options: AutoSleepOptions) {
    this.options = options;
  }

  start(): void {
    this.lastActivity = Date.now();
    this.resetTimer();
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.sleeping = false;
  }

  recordActivity(): void {
    this.lastActivity = Date.now();
    if (this.sleeping) {
      this.sleeping = false;
      this.options.onWake();
    }
    this.resetTimer();
  }

  isSleeping(): boolean {
    return this.sleeping;
  }

  getIdleMs(): number {
    return Date.now() - this.lastActivity;
  }

  private resetTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.sleeping = true;
      this.options.onSleep();
    }, this.options.idleTimeoutMs);
  }
}
