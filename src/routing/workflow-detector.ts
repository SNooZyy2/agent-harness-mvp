/**
 * Workflow Detector (ADR-007 Part 4, J30).
 *
 * Detects workflow type from task descriptions using keyword heuristics.
 * Used to prepend workflow identifiers before embedding, so SONA clusters
 * workflows separately without requiring separate instances.
 *
 * Supported workflows: research, coding, unknown.
 * Prefix format: "[research] ...", "[coding] ...", no prefix for unknown.
 */

export type WorkflowType = 'research' | 'coding' | 'unknown';

interface WorkflowRule {
  readonly workflow: WorkflowType;
  readonly keywords: ReadonlyArray<string>;
}

const WORKFLOW_RULES: ReadonlyArray<WorkflowRule> = [
  {
    workflow: 'research',
    keywords: ['analyze', 'read', 'investigate', 'review', 'audit', 'examine', 'research', 'study', 'findings'],
  },
  {
    workflow: 'coding',
    keywords: ['implement', 'fix', 'build', 'create', 'refactor', 'add', 'write', 'develop', 'deploy'],
  },
];

const PREFIX_REGEX = /^\[(\w+)\]\s*/;

export class WorkflowDetector {
  /**
   * Detect workflow type from a task description using keyword matching.
   * Returns 'unknown' if no keywords match.
   */
  detect(taskDescription: string): WorkflowType {
    const lower = taskDescription.toLowerCase();

    for (const rule of WORKFLOW_RULES) {
      for (const keyword of rule.keywords) {
        if (lower.includes(keyword)) {
          return rule.workflow;
        }
      }
    }

    return 'unknown';
  }

  /**
   * Prepend workflow prefix to task description.
   * If workflow is unknown, returns the description unchanged.
   * If already prefixed, returns unchanged (no double-prefix).
   */
  addPrefix(taskDescription: string): string {
    // Already prefixed — don't double-prefix
    if (PREFIX_REGEX.test(taskDescription)) {
      return taskDescription;
    }

    const workflow = this.detect(taskDescription);
    if (workflow === 'unknown') {
      return taskDescription;
    }

    return `[${workflow}] ${taskDescription}`;
  }

  /**
   * Extract workflow prefix from a prefixed task description.
   * Returns the workflow type and the original (unprefixed) description.
   */
  extractPrefix(prefixedDescription: string): { workflow: WorkflowType; original: string } {
    const match = prefixedDescription.match(PREFIX_REGEX);
    if (match) {
      const prefix = match[1]!;
      const original = prefixedDescription.slice(match[0].length);
      if (prefix === 'research' || prefix === 'coding') {
        return { workflow: prefix, original };
      }
      // Unknown prefix string — treat as unknown workflow but still strip
      return { workflow: 'unknown', original };
    }
    return { workflow: 'unknown', original: prefixedDescription };
  }
}
