interface ComponentProfile {
  readonly name: string;
  readonly estimatedMb: number;
}

export interface MemoryProfile {
  readonly rssMb: number;
  readonly heapUsedMb: number;
  readonly totalMb: number;
  readonly components: readonly ComponentProfile[];
}

/**
 * MemoryProfiler — component-level memory breakdown (ADR-005 Part 6).
 *
 * Reports RSS, heap, and per-component estimates. Custom components
 * (SONA, HNSW, EWC) can register size estimators for granular tracking.
 */
export class MemoryProfiler {
  private readonly customComponents = new Map<string, () => number>();

  registerComponent(name: string, estimateMb: () => number): void {
    this.customComponents.set(name, estimateMb);
  }

  profile(): MemoryProfile {
    const mem = process.memoryUsage();
    const rssMb = Math.round(mem.rss / 1024 / 1024 * 10) / 10;
    const heapUsedMb = Math.round(mem.heapUsed / 1024 / 1024 * 10) / 10;
    const heapTotalMb = Math.round(mem.heapTotal / 1024 / 1024 * 10) / 10;
    const externalMb = Math.round(mem.external / 1024 / 1024 * 10) / 10;

    const components: ComponentProfile[] = [
      { name: 'node-baseline', estimatedMb: heapTotalMb },
      { name: 'external-buffers', estimatedMb: externalMb },
    ];

    for (const [name, estimator] of this.customComponents) {
      try {
        components.push({ name, estimatedMb: estimator() });
      } catch {
        components.push({ name, estimatedMb: 0 });
      }
    }

    return { rssMb, heapUsedMb, totalMb: rssMb, components };
  }

  isOverCeiling(ceilingMb: number): boolean {
    const mem = process.memoryUsage();
    return mem.rss / 1024 / 1024 > ceilingMb;
  }
}
