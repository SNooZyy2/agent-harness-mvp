import type { ExtractedTrajectory, ExtractedStep } from './extract.js';
import { COLD_START_DISCOUNT } from '../learning/cold-start.js';

/**
 * ETL Transform (ADR-008 Part 6).
 *
 * Retroactively labels agent types based on finding patterns,
 * and applies 0.7× confidence discount to all transformed trajectories.
 *
 * Labeling rules (from ADR-008 §Part 3):
 *   FACADE category + severity >= HIGH  → facade-detector
 *   finding_count = 0                   → scanner
 *   severity = CRITICAL (non-FACADE)    → reader
 *   category IN (INTEGRATION, ARCHITECTURE) → mapper
 *   All others                          → reader (default)
 */

export interface StepLabelInput {
  readonly findingCount: number;
  readonly weightedSeverity: number;
  readonly depth: string;
  readonly categories: ReadonlyArray<string>;
  readonly maxSeverity: string | null;
}

export interface TransformedStep extends ExtractedStep {
  readonly retroactiveAgentType: string;
  readonly categories: ReadonlyArray<string>;
  readonly maxSeverity: string | null;
}

export interface TransformedTrajectory {
  readonly sessionId: number;
  readonly sessionName: string;
  readonly taskDescription: string;
  readonly steps: ReadonlyArray<TransformedStep>;
  readonly quality: number;
}

/**
 * Label the retroactive agent type for a single step.
 */
export function labelAgentType(input: StepLabelInput): string {
  // Rule 1: FACADE + high/critical severity → facade-detector
  if (input.categories.includes('FACADE') &&
      (input.maxSeverity === 'HIGH' || input.maxSeverity === 'CRITICAL')) {
    return 'facade-detector';
  }

  // Rule 2: No findings → scanner
  if (input.findingCount === 0) {
    return 'scanner';
  }

  // Rule 3: CRITICAL severity (non-FACADE) → reader
  if (input.maxSeverity === 'CRITICAL') {
    return 'reader';
  }

  // Rule 4: INTEGRATION or ARCHITECTURE category → mapper
  if (input.categories.includes('INTEGRATION') || input.categories.includes('ARCHITECTURE')) {
    return 'mapper';
  }

  // Default: reader
  return 'reader';
}

/**
 * Transform extracted trajectories: add agent-type labels and apply discount.
 */
export function transformTrajectories(
  trajectories: ReadonlyArray<ExtractedTrajectory>,
): TransformedTrajectory[] {
  return trajectories.map(traj => {
    const transformedSteps: TransformedStep[] = traj.steps.map(step => {
      // Infer categories and max severity from the step's finding data
      // Note: the extract step doesn't carry per-finding detail,
      // so we infer from weightedSeverity and findingCount
      const { categories, maxSeverity } = inferFindingMetadata(step);

      return {
        ...step,
        retroactiveAgentType: labelAgentType({
          findingCount: step.findingCount,
          weightedSeverity: step.weightedSeverity,
          depth: step.depth,
          categories,
          maxSeverity,
        }),
        categories,
        maxSeverity,
      };
    });

    const discountedQuality = Math.max(0, Math.min(1, traj.quality * COLD_START_DISCOUNT));

    return {
      sessionId: traj.sessionId,
      sessionName: traj.sessionName,
      taskDescription: traj.taskDescription,
      steps: transformedSteps,
      quality: discountedQuality,
    };
  });
}

/**
 * Infer finding metadata from step-level aggregates.
 * The extract phase provides findingCount and weightedSeverity but not
 * individual finding categories. We infer what we can:
 * - maxSeverity from weightedSeverity / findingCount ratio
 * - categories are empty (not available from extract-level data)
 *
 * When the ETL runs against real research.db with per-finding data,
 * the extractEnhanced() variant will provide actual categories.
 */
function inferFindingMetadata(step: ExtractedStep): {
  categories: string[];
  maxSeverity: string | null;
} {
  if (step.findingCount === 0) {
    return { categories: [], maxSeverity: null };
  }

  // Infer max severity from weighted severity ratio
  const avgWeight = step.weightedSeverity / step.findingCount;
  let maxSeverity: string;
  if (avgWeight >= 3.5) maxSeverity = 'CRITICAL';
  else if (avgWeight >= 2.5) maxSeverity = 'HIGH';
  else if (avgWeight >= 1.5) maxSeverity = 'MEDIUM';
  else maxSeverity = 'LOW';

  return { categories: [], maxSeverity };
}
