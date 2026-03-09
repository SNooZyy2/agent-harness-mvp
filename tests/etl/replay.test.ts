import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReplayEngine, agentTypeToTier } from '../../src/etl/replay.js';
import type { TransformedTrajectory, TransformedStep } from '../../src/etl/transform.js';
import type { RouteRequest, RouteResponse } from '../../src/shared/types.js';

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
    sessionName: 'test',
    taskDescription: 'implement feature',
    steps: [makeStep()],
    quality: 0.5,
    ...overrides,
  };
}

describe('agentTypeToTier', () => {
  it('maps scanner to haiku', () => {
    expect(agentTypeToTier('scanner')).toBe('haiku');
  });

  it('maps reader to sonnet', () => {
    expect(agentTypeToTier('reader')).toBe('sonnet');
  });

  it('maps facade-detector to sonnet', () => {
    expect(agentTypeToTier('facade-detector')).toBe('sonnet');
  });

  it('maps mapper to opus', () => {
    expect(agentTypeToTier('mapper')).toBe('opus');
  });

  it('maps unknown types to sonnet (default)', () => {
    expect(agentTypeToTier('unknown')).toBe('sonnet');
  });
});

describe('ReplayEngine', () => {
  let mockRouter: { route: ReturnType<typeof vi.fn> };
  let engine: ReplayEngine;

  beforeEach(() => {
    mockRouter = {
      route: vi.fn().mockReturnValue({
        model: 'claude-sonnet-4-6',
        confidence: 0.5,
        reason: 'default',
        tier: 'sonnet',
      } satisfies RouteResponse),
    };
    engine = new ReplayEngine({ route: (req: RouteRequest) => mockRouter.route(req) });
  });

  it('routes each step and compares against optimal tier', () => {
    const traj = makeTrajectory({
      taskDescription: 'implement feature',
      steps: [
        makeStep({ retroactiveAgentType: 'reader' }),   // optimal: sonnet
        makeStep({ retroactiveAgentType: 'scanner' }),   // optimal: haiku
      ],
    });

    // Router returns sonnet for everything
    const result = engine.replay([traj]);

    expect(result.totalSteps).toBe(2);
    expect(result.matchedSteps).toBe(1);  // reader→sonnet matches, scanner→haiku doesn't
    expect(result.accuracy).toBeCloseTo(0.5, 2);
  });

  it('reports 100% accuracy when all routes match', () => {
    const traj = makeTrajectory({
      steps: [
        makeStep({ retroactiveAgentType: 'reader' }),
        makeStep({ retroactiveAgentType: 'facade-detector' }),
      ],
    });

    // Router returns sonnet → matches both reader and facade-detector
    const result = engine.replay([traj]);

    expect(result.accuracy).toBe(1.0);
    expect(result.matchedSteps).toBe(2);
  });

  it('routes each trajectory by its taskDescription', () => {
    const trajs = [
      makeTrajectory({ taskDescription: 'security audit', steps: [makeStep()] }),
      makeTrajectory({ taskDescription: 'format code', steps: [makeStep()] }),
    ];

    engine.replay(trajs);

    expect(mockRouter.route).toHaveBeenCalledTimes(2);
    expect(mockRouter.route).toHaveBeenCalledWith({ taskDescription: 'security audit' });
    expect(mockRouter.route).toHaveBeenCalledWith({ taskDescription: 'format code' });
  });

  it('handles trajectories with no steps', () => {
    const result = engine.replay([makeTrajectory({ steps: [] })]);

    expect(result.totalSteps).toBe(0);
    expect(result.accuracy).toBe(1.0); // No steps = vacuously true
  });

  it('handles empty trajectory list', () => {
    const result = engine.replay([]);

    expect(result.totalSteps).toBe(0);
    expect(result.accuracy).toBe(1.0);
  });

  it('tracks per-tier breakdown in results', () => {
    mockRouter.route.mockReturnValue({
      model: 'claude-sonnet-4-6', confidence: 0.5, reason: 'default', tier: 'sonnet',
    } satisfies RouteResponse);

    const traj = makeTrajectory({
      steps: [
        makeStep({ retroactiveAgentType: 'reader' }),    // sonnet correct
        makeStep({ retroactiveAgentType: 'mapper' }),     // opus needed, got sonnet
        makeStep({ retroactiveAgentType: 'scanner' }),    // haiku needed, got sonnet
      ],
    });

    const result = engine.replay([traj]);

    expect(result.breakdown.sonnet).toEqual({ correct: 1, total: 1 });
    expect(result.breakdown.opus).toEqual({ correct: 0, total: 1 });
    expect(result.breakdown.haiku).toEqual({ correct: 0, total: 1 });
  });

  it('includes session-level results for debugging', () => {
    const result = engine.replay([
      makeTrajectory({ sessionId: 42, taskDescription: 'task A', steps: [makeStep()] }),
    ]);

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]!.sessionId).toBe(42);
    expect(result.sessions[0]!.taskDescription).toBe('task A');
  });
});
