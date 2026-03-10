import { describe, it, expect } from 'vitest';
import { formatRouteResponse, formatLearnResponse } from '../../src/hooks/dense-formatter.js';
import { estimateTokens } from '../../src/budget/token-estimator.js';
import type { RouteResponse, LearnResponse } from '../../src/shared/types.js';

describe('estimateTokens', () => {
  it('estimates ~4 chars per token (ADR-004 §4.4)', () => {
    // 40 chars → ~10 tokens
    const text = 'a'.repeat(40);
    expect(estimateTokens(text)).toBe(10);
  });

  it('returns 0 for empty string', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('rounds up partial tokens', () => {
    // 5 chars → ceil(5/4) = 2
    expect(estimateTokens('hello')).toBe(2);
  });
});

describe('formatRouteResponse', () => {
  const baseResponse: RouteResponse = {
    model: 'claude-sonnet-4-6',
    confidence: 0.92,
    reason: 'embedding',
    tier: 'sonnet',
  };

  it('starts with [HARNESS v1] header (ADR-002 format rule)', () => {
    const output = formatRouteResponse(baseResponse);
    expect(output.startsWith('[HARNESS v1]\n')).toBe(true);
  });

  it('includes [ROUTING] line with model, confidence (2dp), and basis', () => {
    const output = formatRouteResponse(baseResponse);
    expect(output).toContain('[ROUTING] model=sonnet confidence=0.92 basis=embedding');
  });

  it('maps tier names correctly in [ROUTING] line', () => {
    const opusResponse: RouteResponse = { model: 'claude-opus-4-6', confidence: 0.8, reason: 'keyword:security', tier: 'opus' };
    const output = formatRouteResponse(opusResponse);
    expect(output).toContain('[ROUTING] model=opus confidence=0.80 basis=keyword:security');
  });

  it('includes enrichment section lines when enrichment provided', () => {
    const enriched: RouteResponse = {
      ...baseResponse,
      enrichment: [
        { priority: 3, tag: 'HISTORY', content: 'similar=5 succeeded=4 avg_time=2.1min', tokens: 20 },
      ],
    };
    const output = formatRouteResponse(enriched);
    expect(output).toContain('[HISTORY]');
    expect(output).toContain('similar=5');
    expect(output).toContain('succeeded=4');
  });

  it('omits [HISTORY] line when no enrichment', () => {
    const output = formatRouteResponse(baseResponse);
    expect(output).not.toContain('[HISTORY]');
  });

  it('stays under 200 tokens per hook (ADR-002 token ceiling)', () => {
    const enriched: RouteResponse = {
      ...baseResponse,
      enrichment: [
        { priority: 2, tag: 'SYMBOLS', content: 'auth.ts: 47 exports, 12 consumed by middleware.ts', tokens: 20 },
        { priority: 3, tag: 'DEPS', content: 'auth.ts → jwt-utils.ts (import), → user-model.ts (type)', tokens: 25 },
        { priority: 4, tag: 'HISTORY', content: 'similar=5 succeeded=4 avg_time=2.1min last_failure=wrong_agent', tokens: 20 },
      ],
    };
    const output = formatRouteResponse(enriched);
    const tokens = estimateTokens(output);
    expect(tokens).toBeLessThanOrEqual(200);
  });

  it('has one [TAG] per line format', () => {
    const output = formatRouteResponse(baseResponse);
    const lines = output.split('\n').filter(l => l.length > 0);
    // First line is header, rest are [TAG] lines
    expect(lines[0]).toBe('[HARNESS v1]');
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i]).toMatch(/^\[.+\]/);
    }
  });

  it('truncates output if it would exceed 200 tokens', () => {
    const bigEnrichment = Array.from({ length: 50 }, (_, i) => ({
      priority: i + 2,
      tag: `KEY${i}`,
      content: 'x'.repeat(20),
      tokens: 10,
    }));
    const response: RouteResponse = { ...baseResponse, enrichment: bigEnrichment };
    const output = formatRouteResponse(response);
    expect(estimateTokens(output)).toBeLessThanOrEqual(200);
  });
});

describe('formatLearnResponse', () => {
  const baseResponse: LearnResponse = {
    trajectoryId: 42,
    quality: 0.85,
    divergence: false,
  };

  it('starts with [HARNESS v1] header', () => {
    const output = formatLearnResponse(baseResponse);
    expect(output.startsWith('[HARNESS v1]\n')).toBe(true);
  });

  it('includes [LEARN] line with trajectory ID, quality (2dp), patterns, and buffer', () => {
    const output = formatLearnResponse(baseResponse, { patternCount: 5, bufferSize: 12 });
    expect(output).toContain('[LEARN] trajectory=42 quality=0.85 patterns=5 buffer=12');
  });

  it('defaults patterns and buffer to 0 when not provided', () => {
    const output = formatLearnResponse(baseResponse);
    expect(output).toContain('patterns=0 buffer=0');
  });

  it('formats quality to exactly 2 decimal places', () => {
    const resp: LearnResponse = { trajectoryId: 1, quality: 0.7532, divergence: false };
    const output = formatLearnResponse(resp);
    expect(output).toContain('quality=0.75');
    expect(output).not.toContain('quality=0.7532');
  });

  it('includes divergence flag when diverged', () => {
    const diverged: LearnResponse = { ...baseResponse, divergence: true };
    const output = formatLearnResponse(diverged);
    expect(output).toContain('diverged=true');
  });

  it('stays under 50 tokens (ADR-002 post-task budget)', () => {
    const output = formatLearnResponse(baseResponse);
    expect(estimateTokens(output)).toBeLessThanOrEqual(50);
  });
});
