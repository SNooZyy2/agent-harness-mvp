import { MetricsCollector, type CoreMetrics } from './metrics-collector.js';

/**
 * MetricsCli — query and format metrics from harness.db (ADR-005 Part 9).
 *
 * Output format: `metric.name:  value (status)`
 * No dashboard in MVP — SQL-queryable with CLI formatter.
 */
export class MetricsCli {
  private readonly collector: MetricsCollector;

  constructor(collector: MetricsCollector) {
    this.collector = collector;
  }

  getSummary(sessionId?: number): CoreMetrics {
    return this.collector.computeAll(sessionId);
  }

  formatSession(sessionId?: number): string {
    const m = this.collector.computeAll(sessionId);
    const lines: string[] = [
      fmt('routing.accuracy', m.learning.accuracy, m.learning.health),
      fmt('routing.velocity', m.learning.velocity),
      fmt('routing.health', m.learning.health),
      fmt('patterns.learned', m.learning.patternsLearned),
      fmt('overhead.tokens', m.harness.overheadTokens),
      fmt('waste.misroutes', m.harness.wasteMisroutes),
      fmt('waste.duplicates', m.harness.wasteDuplicates),
      fmt('findings/agent', m.harness.findingsPerAgent),
      fmt('findings/1k_tok', m.harness.findingsPer1kTokens),
    ];
    for (const [agent, perf] of Object.entries(m.learning.agentPerformance)) {
      lines.push(fmt(`agents.performance.${agent}`, perf));
    }
    return lines.join('\n');
  }
}

function fmt(name: string, value: number | string | null, extra?: string): string {
  const v = value === null ? 'null' : typeof value === 'number' ? value.toFixed(2) : value;
  const suffix = extra ? ` (${extra})` : '';
  return `${name.padEnd(20)} ${v}${suffix}`;
}
