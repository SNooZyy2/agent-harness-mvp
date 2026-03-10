export interface DegradationEvent {
  readonly event: string;
  readonly from?: number;
  readonly to?: number;
  readonly reason?: string;
  readonly accuracy?: number;
  readonly window?: number;
}

interface LoggedEvent extends DegradationEvent {
  readonly ts: number;
}

type OutputFn = (message: string) => void;

/**
 * DegradationLogger — structured JSON events to stderr (ADR-007 Part 6).
 *
 * Replaces silent continueOnError swallowing with visible degradation events.
 */
const MAX_HISTORY = 1000;

export class DegradationLogger {
  private readonly output: OutputFn;
  private readonly history: LoggedEvent[] = [];

  constructor(output?: OutputFn) {
    this.output = output ?? ((msg) => process.stderr.write(msg + '\n'));
  }

  format(event: DegradationEvent): string {
    const logged = this.toLogged(event);
    return JSON.stringify(logged);
  }

  log(event: DegradationEvent): void {
    const logged = this.toLogged(event);
    if (this.history.length >= MAX_HISTORY) {
      this.history.shift();
    }
    this.history.push(logged);
    this.output(JSON.stringify(logged));
  }

  private toLogged(event: DegradationEvent): LoggedEvent {
    return { ...event, ts: Math.floor(Date.now() / 1000) };
  }

  getHistory(): readonly LoggedEvent[] {
    return this.history;
  }
}
