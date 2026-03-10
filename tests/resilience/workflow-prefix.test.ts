import { describe, it, expect } from 'vitest';
import { addWorkflowPrefix, extractWorkflowPrefix } from '../../src/resilience/workflow-prefix.js';

describe('Workflow Prefix (ADR-007 Part 4, J30)', () => {
  it('adds [research] prefix for research keywords', () => {
    expect(addWorkflowPrefix('analyze code patterns')).toBe('[research] analyze code patterns');
    expect(addWorkflowPrefix('investigate memory leak')).toBe('[research] investigate memory leak');
  });

  it('adds [testing] prefix for test keywords', () => {
    expect(addWorkflowPrefix('write unit tests')).toBe('[testing] write unit tests');
    expect(addWorkflowPrefix('run vitest suite')).toBe('[testing] run vitest suite');
  });

  it('adds [review] prefix for review keywords', () => {
    expect(addWorkflowPrefix('review pull request')).toBe('[review] review pull request');
  });

  it('defaults to [coding] prefix', () => {
    expect(addWorkflowPrefix('implement new feature')).toBe('[coding] implement new feature');
  });

  it('extracts prefix from prefixed description', () => {
    const result = extractWorkflowPrefix('[research] analyze code');
    expect(result.prefix).toBe('research');
    expect(result.original).toBe('analyze code');
  });

  it('returns coding prefix for unprefixed description', () => {
    const result = extractWorkflowPrefix('implement feature');
    expect(result.prefix).toBe('coding');
    expect(result.original).toBe('implement feature');
  });

  it('case-insensitive keyword matching', () => {
    expect(addWorkflowPrefix('ANALYZE security vulnerabilities')).toBe('[research] ANALYZE security vulnerabilities');
  });
});
