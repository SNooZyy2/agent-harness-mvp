/**
 * Workflow Prefix (ADR-007 Part 4, J30).
 *
 * Thin wrapper around WorkflowDetector for backward compatibility.
 * Delegates to the canonical WorkflowDetector in src/routing/.
 */

import { WorkflowDetector } from '../routing/workflow-detector.js';

const detector = new WorkflowDetector();

/**
 * Detect workflow from task description and prepend prefix.
 * If workflow is unknown, returns the description unchanged (no prefix).
 */
export function addWorkflowPrefix(taskDescription: string): string {
  return detector.addPrefix(taskDescription);
}

/**
 * Extract workflow prefix from a prefixed task description.
 * Returns { prefix, original } where prefix is the workflow name string.
 */
export function extractWorkflowPrefix(prefixedDescription: string): { prefix: string; original: string } {
  const result = detector.extractPrefix(prefixedDescription);
  return { prefix: result.workflow, original: result.original };
}
