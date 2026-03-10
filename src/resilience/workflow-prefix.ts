/**
 * Workflow Prefix (ADR-007 Part 4, J30).
 *
 * Prepends a workflow identifier to task descriptions before embedding,
 * giving the embedding model a semantic signal to cluster workflows separately.
 *
 * Prefixes: [research], [coding], [review], [testing], etc.
 */

const WORKFLOW_PATTERNS: ReadonlyArray<{ prefix: string; keywords: ReadonlyArray<string> }> = [
  { prefix: '[research]', keywords: ['analyze', 'research', 'investigate', 'study', 'findings', 'audit'] },
  { prefix: '[testing]', keywords: ['test', 'spec', 'assert', 'expect', 'coverage', 'vitest'] },
  { prefix: '[review]', keywords: ['review', 'inspect', 'examine', 'check quality'] },
  { prefix: '[coding]', keywords: [] }, // default
];

/**
 * Detect workflow from task description and prepend prefix.
 */
export function addWorkflowPrefix(taskDescription: string): string {
  const lower = taskDescription.toLowerCase();

  for (const { prefix, keywords } of WORKFLOW_PATTERNS) {
    if (keywords.length === 0) continue;
    for (const keyword of keywords) {
      if (lower.includes(keyword)) {
        return `${prefix} ${taskDescription}`;
      }
    }
  }

  // Default to [coding]
  return `[coding] ${taskDescription}`;
}

/**
 * Extract workflow prefix from a prefixed task description.
 */
export function extractWorkflowPrefix(prefixedDescription: string): { prefix: string; original: string } {
  const match = prefixedDescription.match(/^\[(\w+)\]\s*/);
  if (match) {
    return { prefix: match[1]!, original: prefixedDescription.slice(match[0].length) };
  }
  return { prefix: 'coding', original: prefixedDescription };
}
