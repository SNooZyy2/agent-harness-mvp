import type { RouteRequest, LearnRequest } from '../shared/types.js';

/**
 * Normalize a raw JSON payload into a RouteRequest.
 * Accepts both direct { taskDescription } and Claude hook format { tool_input: { description } }.
 */
export function normalizeRouteRequest(parsed: Record<string, unknown>): RouteRequest {
  if (parsed.taskDescription) {
    return parsed as unknown as RouteRequest;
  }
  const toolInput = parsed.tool_input as Record<string, unknown> | undefined;
  if (toolInput?.description) {
    return {
      taskDescription: String(toolInput.description),
      sessionId: parsed.sessionId as number | undefined,
      agentType: parsed.agentType as string | undefined,
      taskCategory: parsed.taskCategory as string | undefined,
    };
  }
  throw new Error('taskDescription required');
}

/**
 * Normalize a raw JSON payload into a LearnRequest.
 * Accepts both direct { taskDescription, model, outcome } and Claude hook format.
 */
export function normalizeLearnRequest(parsed: Record<string, unknown>): LearnRequest {
  if (parsed.taskDescription && parsed.model) {
    return parsed as unknown as LearnRequest;
  }
  const toolInput = parsed.tool_input as Record<string, unknown> | undefined;
  const toolResult = parsed.tool_result as Record<string, unknown> | undefined;
  if (toolInput?.description) {
    const model = parsed.model ?? toolResult?.model;
    if (!model) throw new Error('model required');
    return {
      taskDescription: String(toolInput.description),
      model: String(model),
      outcome: (toolResult?.outcome as LearnRequest['outcome']) ?? 'success',
      sessionId: (parsed.sessionId as number) ?? 0,
      recommendedModel: parsed.recommendedModel as string | undefined,
      taskCategory: parsed.taskCategory as string | undefined,
      findingsCount: toolResult?.findingsCount as number | undefined,
      linesAnalyzed: toolResult?.linesAnalyzed as number | undefined,
      totalLines: toolResult?.totalLines as number | undefined,
      hasHighSeverity: toolResult?.hasHighSeverity as boolean | undefined,
      durationMs: toolResult?.durationMs as number | undefined,
      eventId: parsed.eventId as string | undefined,
    };
  }
  throw new Error('taskDescription required');
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
