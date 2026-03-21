import type { RouteRequest, LearnRequest } from '../shared/types.js';

/**
 * Normalize a raw JSON payload into a RouteRequest.
 * Accepts both direct { taskDescription } and Claude hook format { tool_input: { description } }.
 */
export function normalizeRouteRequest(parsed: Record<string, unknown>): RouteRequest {
  if (parsed.taskDescription) {
    if (typeof parsed.taskDescription !== 'string') {
      throw new Error('taskDescription must be a string');
    }
    if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'number') {
      throw new Error('sessionId must be a number');
    }
    if (parsed.agentType !== undefined && typeof parsed.agentType !== 'string') {
      throw new Error('agentType must be a string');
    }
    if (parsed.taskCategory !== undefined && typeof parsed.taskCategory !== 'string') {
      throw new Error('taskCategory must be a string');
    }
    return {
      taskDescription: parsed.taskDescription,
      sessionId: parsed.sessionId as number | undefined,
      agentType: parsed.agentType as string | undefined,
      taskCategory: parsed.taskCategory as string | undefined,
    };
  }
  const toolInput = parsed.tool_input as Record<string, unknown> | undefined;
  if (toolInput?.description) {
    if (typeof toolInput.description !== 'string') {
      throw new Error('taskDescription must be a string');
    }
    if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'number') {
      throw new Error('sessionId must be a number');
    }
    if (parsed.agentType !== undefined && typeof parsed.agentType !== 'string') {
      throw new Error('agentType must be a string');
    }
    if (parsed.taskCategory !== undefined && typeof parsed.taskCategory !== 'string') {
      throw new Error('taskCategory must be a string');
    }
    return {
      taskDescription: toolInput.description,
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
    if (typeof parsed.taskDescription !== 'string') {
      throw new Error('taskDescription must be a string');
    }
    if (typeof parsed.model !== 'string') {
      throw new Error('model must be a string');
    }
    if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'number') {
      throw new Error('sessionId must be a number');
    }
    if (parsed.outcome !== undefined && !['success', 'failure', 'partial', 'escalated'].includes(parsed.outcome as string)) {
      throw new Error('outcome must be one of: success, failure, partial, escalated');
    }
    if (parsed.recommendedModel !== undefined && typeof parsed.recommendedModel !== 'string') {
      throw new Error('recommendedModel must be a string');
    }
    if (parsed.taskCategory !== undefined && typeof parsed.taskCategory !== 'string') {
      throw new Error('taskCategory must be a string');
    }
    if (parsed.findingsCount !== undefined && typeof parsed.findingsCount !== 'number') {
      throw new Error('findingsCount must be a number');
    }
    if (parsed.linesAnalyzed !== undefined && typeof parsed.linesAnalyzed !== 'number') {
      throw new Error('linesAnalyzed must be a number');
    }
    if (parsed.totalLines !== undefined && typeof parsed.totalLines !== 'number') {
      throw new Error('totalLines must be a number');
    }
    if (parsed.hasHighSeverity !== undefined && typeof parsed.hasHighSeverity !== 'boolean') {
      throw new Error('hasHighSeverity must be a boolean');
    }
    if (parsed.durationMs !== undefined && typeof parsed.durationMs !== 'number') {
      throw new Error('durationMs must be a number');
    }
    if (parsed.eventId !== undefined && typeof parsed.eventId !== 'string') {
      throw new Error('eventId must be a string');
    }
    if (parsed.routeConfidence !== undefined && typeof parsed.routeConfidence !== 'number') {
      throw new Error('routeConfidence must be a number');
    }
    if (parsed.routeBasis !== undefined && typeof parsed.routeBasis !== 'string') {
      throw new Error('routeBasis must be a string');
    }
    if (parsed.isShadow !== undefined && typeof parsed.isShadow !== 'boolean') {
      throw new Error('isShadow must be a boolean');
    }
    return {
      taskDescription: parsed.taskDescription,
      model: parsed.model,
      outcome: (parsed.outcome as LearnRequest['outcome']) ?? 'success',
      sessionId: (parsed.sessionId as number) ?? 0,
      recommendedModel: parsed.recommendedModel as string | undefined,
      taskCategory: parsed.taskCategory as string | undefined,
      findingsCount: parsed.findingsCount as number | undefined,
      linesAnalyzed: parsed.linesAnalyzed as number | undefined,
      totalLines: parsed.totalLines as number | undefined,
      hasHighSeverity: parsed.hasHighSeverity as boolean | undefined,
      durationMs: parsed.durationMs as number | undefined,
      eventId: parsed.eventId as string | undefined,
      routeConfidence: parsed.routeConfidence as number | undefined,
      routeBasis: parsed.routeBasis as string | undefined,
      isShadow: parsed.isShadow as boolean | undefined,
    };
  }
  const toolInput = parsed.tool_input as Record<string, unknown> | undefined;
  const toolResult = parsed.tool_result as Record<string, unknown> | undefined;
  if (toolInput?.description) {
    if (typeof toolInput.description !== 'string') {
      throw new Error('taskDescription must be a string');
    }
    const model = parsed.model ?? toolResult?.model;
    if (!model) throw new Error('model required');
    if (typeof model !== 'string') {
      throw new Error('model must be a string');
    }
    if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'number') {
      throw new Error('sessionId must be a number');
    }
    const outcome = toolResult?.outcome ?? 'success';
    if (!['success', 'failure', 'partial', 'escalated'].includes(outcome as string)) {
      throw new Error('outcome must be one of: success, failure, partial, escalated');
    }
    if (parsed.recommendedModel !== undefined && typeof parsed.recommendedModel !== 'string') {
      throw new Error('recommendedModel must be a string');
    }
    if (parsed.taskCategory !== undefined && typeof parsed.taskCategory !== 'string') {
      throw new Error('taskCategory must be a string');
    }
    if (toolResult?.findingsCount !== undefined && typeof toolResult.findingsCount !== 'number') {
      throw new Error('findingsCount must be a number');
    }
    if (toolResult?.linesAnalyzed !== undefined && typeof toolResult.linesAnalyzed !== 'number') {
      throw new Error('linesAnalyzed must be a number');
    }
    if (toolResult?.totalLines !== undefined && typeof toolResult.totalLines !== 'number') {
      throw new Error('totalLines must be a number');
    }
    if (toolResult?.hasHighSeverity !== undefined && typeof toolResult.hasHighSeverity !== 'boolean') {
      throw new Error('hasHighSeverity must be a boolean');
    }
    if (toolResult?.durationMs !== undefined && typeof toolResult.durationMs !== 'number') {
      throw new Error('durationMs must be a number');
    }
    if (parsed.eventId !== undefined && typeof parsed.eventId !== 'string') {
      throw new Error('eventId must be a string');
    }
    return {
      taskDescription: toolInput.description,
      model,
      outcome: outcome as LearnRequest['outcome'],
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
