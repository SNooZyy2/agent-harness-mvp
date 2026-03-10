import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EtlLoader } from '../../src/etl/load.js';
import type { TransformedTrajectory, TransformedStep } from '../../src/etl/transform.js';
import type { ColdStartResult, SeedEntry } from '../../src/learning/cold-start.js';

function makeStep(overrides: Partial<TransformedStep> = {}): TransformedStep {
  return {
    filePath: 'src/foo.ts',
    fileSize: 100,
    depth: 'DEEP',
    linesRead: 80,
    findingCount: 2,
    weightedSeverity: 5,
    retroactiveAgentType: 'reader',
    categories: [],
    maxSeverity: 'HIGH',
    ...overrides,
  };
}

function makeTrajectory(overrides: Partial<TransformedTrajectory> = {}): TransformedTrajectory {
  return {
    sessionId: 1,
    sessionName: 'test-session',
    taskDescription: 'analyze authentication system',
    steps: [makeStep()],
    quality: 0.56,
    ...overrides,
  };
}

describe('EtlLoader', () => {
  let mockSeeder: {
    needsSeeding: ReturnType<typeof vi.fn>;
    seed: ReturnType<typeof vi.fn>;
  };
  let loader: EtlLoader;

  beforeEach(() => {
    mockSeeder = {
      needsSeeding: vi.fn().mockReturnValue(true),
      seed: vi.fn().mockReturnValue({
        seededCount: 0,
        skippedCount: 0,
        durationMs: 10,
        patternsExtracted: 0,
      } satisfies ColdStartResult),
    };
    loader = new EtlLoader({ seeder: mockSeeder });
  });

  it('converts transformed trajectories to seed entries and calls seeder', () => {
    const trajectories = [
      makeTrajectory({ sessionId: 1, taskDescription: 'task A', quality: 0.5 }),
      makeTrajectory({ sessionId: 2, taskDescription: 'task B', quality: 0.7 }),
    ];

    mockSeeder.seed.mockReturnValue({
      seededCount: 2, skippedCount: 0, durationMs: 15, patternsExtracted: 1,
    } satisfies ColdStartResult);

    const result = loader.load(trajectories);

    expect(mockSeeder.seed).toHaveBeenCalledOnce();
    const seedEntries = mockSeeder.seed.mock.calls[0]![0] as SeedEntry[];
    expect(seedEntries).toHaveLength(2);
    expect(seedEntries[0]).toEqual({
      taskDescription: 'task A',
      quality: 0.5,
      sessionId: 1,
      steps: [{ context: 'src/foo.ts', action: 'reader', quality: 5 / 4.0 }],
    });
    expect(seedEntries[1]).toEqual({
      taskDescription: 'task B',
      quality: 0.7,
      sessionId: 2,
      steps: [{ context: 'src/foo.ts', action: 'reader', quality: 5 / 4.0 }],
    });
    expect(result.seededCount).toBe(2);
  });

  it('skips loading when seeder reports no seeding needed', () => {
    mockSeeder.needsSeeding.mockReturnValue(false);

    const result = loader.load([makeTrajectory()]);

    expect(mockSeeder.seed).not.toHaveBeenCalled();
    expect(result.seededCount).toBe(0);
    expect(result.skipped).toBe(true);
  });

  it('passes quality through to seeder (seeder applies 0.7× discount)', () => {
    const traj = makeTrajectory({ quality: 0.42 });

    loader.load([traj]);

    const seedEntries = mockSeeder.seed.mock.calls[0]![0] as SeedEntry[];
    expect(seedEntries[0]!.quality).toBe(0.42);
  });

  it('handles empty trajectory list gracefully', () => {
    const result = loader.load([]);

    expect(mockSeeder.seed).not.toHaveBeenCalled();
    expect(result.seededCount).toBe(0);
  });

  it('completes within 500ms for 148 trajectories', () => {
    // ADR-008 Part 7: seeding completes <500ms
    const trajectories = Array.from({ length: 148 }, (_, i) =>
      makeTrajectory({ sessionId: i + 1, taskDescription: `session ${i}` })
    );

    mockSeeder.seed.mockReturnValue({
      seededCount: 148, skippedCount: 0, durationMs: 100, patternsExtracted: 3,
    } satisfies ColdStartResult);

    const start = performance.now();
    const result = loader.load(trajectories);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(500);
    expect(result.seededCount).toBe(148);
  });

  it('returns patterns extracted count from seeder', () => {
    mockSeeder.seed.mockReturnValue({
      seededCount: 5, skippedCount: 0, durationMs: 20, patternsExtracted: 3,
    } satisfies ColdStartResult);

    const result = loader.load([makeTrajectory()]);

    expect(result.patternsExtracted).toBe(3);
  });

  it('reports duration from seeder result', () => {
    mockSeeder.seed.mockReturnValue({
      seededCount: 1, skippedCount: 0, durationMs: 42, patternsExtracted: 0,
    } satisfies ColdStartResult);

    const result = loader.load([makeTrajectory()]);

    expect(result.durationMs).toBe(42);
  });
});
