import { describe, it, expect } from 'vitest';
import { addWorkflowPrefix, extractWorkflowPrefix } from '../../src/resilience/workflow-prefix.js';

describe('Workflow Prefix (ADR-007 Part 4, J30)', () => {
  it('adds [research] prefix for research keywords', () => {
    expect(addWorkflowPrefix('analyze code patterns')).toBe('[research] analyze code patterns');
    expect(addWorkflowPrefix('investigate memory leak')).toBe('[research] investigate memory leak');
  });

  it('adds [research] prefix for review keywords (review is a research workflow)', () => {
    expect(addWorkflowPrefix('review pull request')).toBe('[research] review pull request');
  });

  it('adds [coding] prefix for coding keywords', () => {
    expect(addWorkflowPrefix('implement new feature')).toBe('[coding] implement new feature');
    expect(addWorkflowPrefix('write unit tests')).toBe('[coding] write unit tests');
  });

  it('returns description unchanged for unknown workflow (no prefix)', () => {
    expect(addWorkflowPrefix('hello world')).toBe('hello world');
  });

  it('extracts prefix from prefixed description', () => {
    const result = extractWorkflowPrefix('[research] analyze code');
    expect(result.prefix).toBe('research');
    expect(result.original).toBe('analyze code');
  });

  it('returns unknown prefix for unprefixed description', () => {
    const result = extractWorkflowPrefix('implement feature');
    expect(result.prefix).toBe('unknown');
    expect(result.original).toBe('implement feature');
  });

  it('does not double-prefix an already-prefixed input', () => {
    const alreadyPrefixed = '[research] analyze code patterns';
    expect(addWorkflowPrefix(alreadyPrefixed)).toBe(alreadyPrefixed);

    const codingPrefixed = '[coding] implement new feature';
    expect(addWorkflowPrefix(codingPrefixed)).toBe(codingPrefixed);
  });

  it('case-insensitive keyword matching', () => {
    expect(addWorkflowPrefix('ANALYZE security vulnerabilities')).toBe('[research] ANALYZE security vulnerabilities');
  });
});
