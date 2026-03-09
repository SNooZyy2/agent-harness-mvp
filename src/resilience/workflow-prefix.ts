type Workflow = 'research' | 'coding' | 'general';

const RESEARCH_PATTERNS = [
  'analyze', 'research', 'investigate', 'study', 'examine',
  'read file', 'read src', 'pattern', 'audit', 'review code',
];

const CODING_PATTERNS = [
  'implement', 'fix', 'refactor', 'add feature', 'write test',
  'create', 'update', 'delete', 'modify', 'build',
];

/**
 * Workflow separation via embedding prefix (ADR-007 Part 9).
 *
 * Prepending a workflow identifier gives the embedding model a semantic
 * signal to cluster workflows separately without separate SONA instances.
 */
export function addWorkflowPrefix(workflow: string, description: string): string {
  const prefix = `[${workflow}]`;
  if (description.startsWith(prefix)) return description;
  return `${prefix} ${description}`;
}

export function detectWorkflow(description: string): Workflow {
  const lower = description.toLowerCase();
  for (const p of RESEARCH_PATTERNS) {
    if (lower.includes(p)) return 'research';
  }
  for (const p of CODING_PATTERNS) {
    if (lower.includes(p)) return 'coding';
  }
  return 'general';
}
