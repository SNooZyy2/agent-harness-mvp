import type { HarnessDb } from '../shared/types.js';
import { MetricsCollector, type AllMetrics } from './metrics-collector.js';

/**
 * MetricsCli — query and format metrics from harness.db (ADR-005 Part 9).
 *
 * Output format: `metric.name:  value (status)`
 * No dashboard in MVP — SQL-queryable with CLI formatter.
 */
export class MetricsCli {
  private readonly collector: MetricsCollector;

  constructor(db: HarnessDb) {
    this.collector = new MetricsCollector(db);
  }

  getSummary(sessionId: number): AllMetrics {
    return this.collector.computeAll(sessionId);
  }

  formatSession(sessionId: number): string {
    const m = this.collector.computeAll(sessionId);
    const lines: string[] = [
      fmt('routing.accuracy', m.routingAccuracy, m.routingHealth),
      fmt('routing.velocity', m.routingVelocity),
      fmt('routing.health', m.routingHealth),
      fmt('patterns.learned', m.patternsLearned),
      fmt('overhead.tokens', m.overheadTokens),
      fmt('waste.misroutes', m.wasteMisroutes),
      fmt('waste.duplicates', m.wasteDuplicates),
      fmt('findings/agent', m.findingsPerAgent),
      fmt('findings/1k_tok', m.findingsPer1kTokens),
    ];
    return lines.join('\n');
  }
}

function fmt(name: string, value: number | string | null, extra?: string): string {
  const v = value === null ? 'null' : typeof value === 'number' ? value.toFixed(2) : value;
  const suffix = extra ? ` (${extra})` : '';
  return `${name.padEnd(20)} ${v}${suffix}`;
}
