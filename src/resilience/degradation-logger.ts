export interface DegradationEvent {
  readonly event: string;
  readonly from: number;
  readonly to: number;
  readonly reason: string;
}

interface LoggedEvent extends DegradationEvent {
  readonly timestamp: string;
}

type OutputFn = (message: string) => void;

/**
 * DegradationLogger — structured JSON events to stderr (ADR-007 Part 6).
 *
 * Replaces silent continueOnError swallowing with visible degradation events.
 */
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
    this.history.push(logged);
    this.output(JSON.stringify(logged));
  }

  private toLogged(event: DegradationEvent): LoggedEvent {
    return { ...event, timestamp: new Date().toISOString() };
  }

  getHistory(): readonly LoggedEvent[] {
    return this.history;
  }
}
