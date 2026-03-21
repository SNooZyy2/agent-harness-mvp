import { describe, it, expect } from 'vitest';
import { normalizeRouteRequest, normalizeLearnRequest } from '../../src/sidecar/request-normalizers.js';

describe('normalizeRouteRequest', () => {
  it('passes through valid direct format with all fields', () => {
    const result = normalizeRouteRequest({
      taskDescription: 'analyze code',
      sessionId: 42,
      agentType: 'security',
      taskCategory: 'review',
    });
    expect(result).toEqual({
      taskDescription: 'analyze code',
      sessionId: 42,
      agentType: 'security',
      taskCategory: 'review',
    });
  });

  it('passes through valid direct format with only required fields', () => {
    const result = normalizeRouteRequest({ taskDescription: 'do stuff' });
    expect(result).toEqual({
      taskDescription: 'do stuff',
      sessionId: undefined,
      agentType: undefined,
      taskCategory: undefined,
    });
  });

  it('throws when taskDescription is a number', () => {
    expect(() => normalizeRouteRequest({ taskDescription: 123 }))
      .toThrow('taskDescription must be a string');
  });

  it('throws when sessionId is a string', () => {
    expect(() => normalizeRouteRequest({ taskDescription: 'ok', sessionId: 'bad' }))
      .toThrow('sessionId must be a number');
  });

  it('throws when agentType is a number', () => {
    expect(() => normalizeRouteRequest({ taskDescription: 'ok', agentType: 99 }))
      .toThrow('agentType must be a string');
  });

  it('throws when taskCategory is a boolean', () => {
    expect(() => normalizeRouteRequest({ taskDescription: 'ok', taskCategory: true }))
      .toThrow('taskCategory must be a string');
  });

  it('strips extra properties from the result', () => {
    const result = normalizeRouteRequest({
      taskDescription: 'test',
      extraField: 'should not appear',
    });
    expect(result).toEqual({
      taskDescription: 'test',
      sessionId: undefined,
      agentType: undefined,
      taskCategory: undefined,
    });
    expect((result as Record<string, unknown>).extraField).toBeUndefined();
  });
});

describe('normalizeRouteRequest — tool_input format', () => {
  it('accepts valid tool_input format', () => {
    const result = normalizeRouteRequest({
      tool_input: { description: 'analyze code' },
      sessionId: 5,
      agentType: 'security',
      taskCategory: 'review',
    });
    expect(result).toEqual({
      taskDescription: 'analyze code',
      sessionId: 5,
      agentType: 'security',
      taskCategory: 'review',
    });
  });

  it('accepts tool_input with only description', () => {
    const result = normalizeRouteRequest({
      tool_input: { description: 'task' },
    });
    expect(result).toEqual({
      taskDescription: 'task',
      sessionId: undefined,
      agentType: undefined,
      taskCategory: undefined,
    });
  });

  it('throws when tool_input description is a number', () => {
    expect(() => normalizeRouteRequest({ tool_input: { description: 42 } }))
      .toThrow('taskDescription must be a string');
  });

  it('throws when sessionId is a string in tool_input format', () => {
    expect(() => normalizeRouteRequest({ tool_input: { description: 'ok' }, sessionId: 'bad' }))
      .toThrow('sessionId must be a number');
  });

  it('throws when agentType is a number in tool_input format', () => {
    expect(() => normalizeRouteRequest({ tool_input: { description: 'ok' }, agentType: 99 }))
      .toThrow('agentType must be a string');
  });

  it('throws when taskCategory is a boolean in tool_input format', () => {
    expect(() => normalizeRouteRequest({ tool_input: { description: 'ok' }, taskCategory: true }))
      .toThrow('taskCategory must be a string');
  });
});

describe('normalizeLearnRequest', () => {
  it('passes through valid direct format with all fields', () => {
    const result = normalizeLearnRequest({
      taskDescription: 'analyze code',
      model: 'sonnet',
      outcome: 'success',
      sessionId: 1,
      recommendedModel: 'haiku',
      taskCategory: 'review',
      findingsCount: 5,
      linesAnalyzed: 100,
      totalLines: 200,
      hasHighSeverity: true,
      durationMs: 500,
      eventId: 'evt-1',
    });
    expect(result).toEqual({
      taskDescription: 'analyze code',
      model: 'sonnet',
      outcome: 'success',
      sessionId: 1,
      recommendedModel: 'haiku',
      taskCategory: 'review',
      findingsCount: 5,
      linesAnalyzed: 100,
      totalLines: 200,
      hasHighSeverity: true,
      durationMs: 500,
      eventId: 'evt-1',
    });
  });

  it('passes through valid direct format with only required fields and defaults', () => {
    const result = normalizeLearnRequest({
      taskDescription: 'task',
      model: 'haiku',
    });
    expect(result.taskDescription).toBe('task');
    expect(result.model).toBe('haiku');
    expect(result.outcome).toBe('success');
    expect(result.sessionId).toBe(0);
  });

  it('throws when taskDescription is a number', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 42, model: 'sonnet' }))
      .toThrow('taskDescription must be a string');
  });

  it('throws when model is a number', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 123 }))
      .toThrow('model must be a string');
  });

  it('throws when sessionId is a string', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 'x', sessionId: 'bad' }))
      .toThrow('sessionId must be a number');
  });

  it('throws when outcome is an invalid value', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 'x', outcome: 'invalid' }))
      .toThrow('outcome must be one of');
  });

  it('throws when findingsCount is a string', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 'x', findingsCount: 'bad' }))
      .toThrow('findingsCount must be a number');
  });

  it('throws when hasHighSeverity is a string', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 'x', hasHighSeverity: 'yes' }))
      .toThrow('hasHighSeverity must be a boolean');
  });

  it('throws when durationMs is a string', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 'x', durationMs: 'fast' }))
      .toThrow('durationMs must be a number');
  });

  it('throws when eventId is a number', () => {
    expect(() => normalizeLearnRequest({ taskDescription: 'ok', model: 'x', eventId: 42 }))
      .toThrow('eventId must be a string');
  });

  it('strips extra properties from the result', () => {
    const result = normalizeLearnRequest({
      taskDescription: 'test',
      model: 'haiku',
      bonus: 'nope',
    });
    expect((result as Record<string, unknown>).bonus).toBeUndefined();
  });
});

describe('normalizeLearnRequest — tool_input format', () => {
  it('accepts valid tool_input + tool_result format', () => {
    const result = normalizeLearnRequest({
      tool_input: { description: 'analyze code' },
      model: 'sonnet',
      tool_result: {
        outcome: 'failure',
        findingsCount: 3,
        linesAnalyzed: 50,
        totalLines: 100,
        hasHighSeverity: true,
        durationMs: 200,
      },
      sessionId: 7,
      recommendedModel: 'haiku',
      taskCategory: 'review',
      eventId: 'evt-2',
    });
    expect(result).toEqual({
      taskDescription: 'analyze code',
      model: 'sonnet',
      outcome: 'failure',
      sessionId: 7,
      recommendedModel: 'haiku',
      taskCategory: 'review',
      findingsCount: 3,
      linesAnalyzed: 50,
      totalLines: 100,
      hasHighSeverity: true,
      durationMs: 200,
      eventId: 'evt-2',
    });
  });

  it('falls back to tool_result.model when parsed.model is absent', () => {
    const result = normalizeLearnRequest({
      tool_input: { description: 'task' },
      tool_result: { model: 'haiku' },
    });
    expect(result.model).toBe('haiku');
  });

  it('defaults outcome to success when tool_result has no outcome', () => {
    const result = normalizeLearnRequest({
      tool_input: { description: 'task' },
      model: 'sonnet',
    });
    expect(result.outcome).toBe('success');
  });

  it('throws when model is missing from both parsed and tool_result', () => {
    expect(() => normalizeLearnRequest({ tool_input: { description: 'task' } }))
      .toThrow('model required');
  });

  it('throws when tool_input description is a number', () => {
    expect(() => normalizeLearnRequest({ tool_input: { description: 42 }, model: 'x' }))
      .toThrow('taskDescription must be a string');
  });

  it('throws when model is a number in tool_input format', () => {
    expect(() => normalizeLearnRequest({ tool_input: { description: 'ok' }, model: 123 }))
      .toThrow('model must be a string');
  });

  it('throws when sessionId is a string in tool_input format', () => {
    expect(() => normalizeLearnRequest({ tool_input: { description: 'ok' }, model: 'x', sessionId: 'bad' }))
      .toThrow('sessionId must be a number');
  });

  it('throws when outcome is invalid in tool_result', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      tool_result: { outcome: 'maybe' },
    })).toThrow('outcome must be one of');
  });

  it('throws when findingsCount is a string in tool_result', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      tool_result: { findingsCount: 'bad' },
    })).toThrow('findingsCount must be a number');
  });

  it('throws when hasHighSeverity is a string in tool_result', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      tool_result: { hasHighSeverity: 'yes' },
    })).toThrow('hasHighSeverity must be a boolean');
  });

  it('throws when durationMs is a string in tool_result', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      tool_result: { durationMs: 'fast' },
    })).toThrow('durationMs must be a number');
  });

  it('throws when eventId is a number in tool_input format', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      eventId: 42,
    })).toThrow('eventId must be a string');
  });

  it('throws when recommendedModel is a number in tool_input format', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      recommendedModel: 123,
    })).toThrow('recommendedModel must be a string');
  });

  it('throws when taskCategory is a boolean in tool_input format', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      taskCategory: true,
    })).toThrow('taskCategory must be a string');
  });

  it('throws when linesAnalyzed is a string in tool_result', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      tool_result: { linesAnalyzed: 'many' },
    })).toThrow('linesAnalyzed must be a number');
  });

  it('throws when totalLines is a string in tool_result', () => {
    expect(() => normalizeLearnRequest({
      tool_input: { description: 'ok' },
      model: 'x',
      tool_result: { totalLines: 'all' },
    })).toThrow('totalLines must be a number');
  });
});
