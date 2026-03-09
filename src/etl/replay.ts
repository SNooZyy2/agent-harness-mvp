import type { TransformedTrajectory } from './transform.js';
import type { RouteRequest, RouteResponse } from '../shared/types.js';

/**
 * Offline Replay Engine (ADR-008 Part 8, Tier 1 validation).
 *
 * Replays transformed trajectories through the harness router and
 * compares against ground truth (retroactive agent type from findings).
 *
 * For each trajectory step, the optimal model tier is derived from the
 * step's retroactive agent type:
 *   scanner         → haiku  (lightweight triage)
 *   reader          → sonnet (standard analysis)
 *   facade-detector → sonnet (needs analysis capability)
 *   mapper          → opus   (architecture-level work)
 *
 * A step "matches" when the router's recommended tier equals the
 * optimal tier for that step's agent type.
 */

const AGENT_TYPE_TO_TIER: Record<string, 'haiku' | 'sonnet' | 'opus'> = {
  'scanner': 'haiku',
  'reader': 'sonnet',
  'facade-detector': 'sonnet',
  'mapper': 'opus',
};

export function agentTypeToTier(agentType: string): 'haiku' | 'sonnet' | 'opus' {
  return AGENT_TYPE_TO_TIER[agentType] ?? 'sonnet';
}

export interface TierBreakdown {
  correct: number;
  total: number;
}

export interface SessionResult {
  readonly sessionId: number;
  readonly taskDescription: string;
  readonly routedTier: 'haiku' | 'sonnet' | 'opus';
  readonly totalSteps: number;
  readonly matchedSteps: number;
}

export interface ReplayResult {
  readonly totalSteps: number;
  readonly matchedSteps: number;
  readonly accuracy: number;
  readonly breakdown: Record<'haiku' | 'sonnet' | 'opus', TierBreakdown>;
  readonly sessions: ReadonlyArray<SessionResult>;
}

interface RouterLike {
  route(request: RouteRequest): RouteResponse;
}

export class ReplayEngine {
  private readonly router: RouterLike;

  constructor(router: RouterLike) {
    this.router = router;
  }

  /**
   * Replay transformed trajectories: route each session's task description,
   * then compare the recommended tier against each step's optimal tier.
   */
  replay(trajectories: ReadonlyArray<TransformedTrajectory>): ReplayResult {
    let totalSteps = 0;
    let matchedSteps = 0;
    const breakdown: Record<'haiku' | 'sonnet' | 'opus', TierBreakdown> = {
      haiku: { correct: 0, total: 0 },
      sonnet: { correct: 0, total: 0 },
      opus: { correct: 0, total: 0 },
    };
    const sessions: SessionResult[] = [];

    for (const traj of trajectories) {
      if (traj.steps.length === 0) {
        sessions.push({
          sessionId: traj.sessionId,
          taskDescription: traj.taskDescription,
          routedTier: 'sonnet',
          totalSteps: 0,
          matchedSteps: 0,
        });
        continue;
      }

      const routeResult = this.router.route({ taskDescription: traj.taskDescription });
      const routedTier = routeResult.tier;

      let sessionMatched = 0;
      for (const step of traj.steps) {
        const optimalTier = agentTypeToTier(step.retroactiveAgentType);
        breakdown[optimalTier].total++;
        totalSteps++;

        if (routedTier === optimalTier) {
          matchedSteps++;
          sessionMatched++;
          breakdown[optimalTier].correct++;
        }
      }

      sessions.push({
        sessionId: traj.sessionId,
        taskDescription: traj.taskDescription,
        routedTier,
        totalSteps: traj.steps.length,
        matchedSteps: sessionMatched,
      });
    }

    if (totalSteps === 0 && trajectories.length > 0) {
      process.stderr.write(JSON.stringify({
        event: 'replay_warning',
        message: `${trajectories.length} trajectories produced 0 steps — accuracy is vacuously 1.0`,
      }) + '\n');
    }

    return {
      totalSteps,
      matchedSteps,
      accuracy: totalSteps === 0 ? 1.0 : matchedSteps / totalSteps,
      breakdown,
      sessions,
    };
  }
}
