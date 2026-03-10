import type { ExtractedTrajectory, ExtractedStep } from './extract.js';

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
      const maxSeverity = inferMaxSeverity(step);

      return {
        ...step,
        retroactiveAgentType: labelAgentType({
          findingCount: step.findingCount,
          weightedSeverity: step.weightedSeverity,
          depth: step.depth,
          categories: step.categories,
          maxSeverity,
        }),
        categories: step.categories,
        maxSeverity,
      };
    });

    // Quality passes through — discount is applied once by ColdStartSeeder.seed()
    const quality = traj.quality;

    return {
      sessionId: traj.sessionId,
      sessionName: traj.sessionName,
      taskDescription: traj.taskDescription,
      steps: transformedSteps,
      quality,
    };
  });
}

/**
 * Map max severity weight from extract to severity label.
 * Uses the actual MAX(severity) from the SQL, not an average.
 */
function inferMaxSeverity(step: ExtractedStep): string | null {
  if (step.findingCount === 0) return null;

  const maxWeight = step.maxSeverityWeight;
  if (maxWeight >= 4) return 'CRITICAL';
  if (maxWeight >= 3) return 'HIGH';
  if (maxWeight >= 2) return 'MEDIUM';
  return 'LOW';
}
