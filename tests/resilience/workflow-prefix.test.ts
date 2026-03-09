import { describe, it, expect } from 'vitest';
import { addWorkflowPrefix, detectWorkflow } from '../../src/resilience/workflow-prefix.js';

describe('WorkflowPrefix', () => {
  it('prepends workflow prefix to task description', () => {
    const result = addWorkflowPrefix('research', 'Read src/sona/engine.rs');
    expect(result).toBe('[research] Read src/sona/engine.rs');
  });

  it('detectWorkflow identifies research tasks', () => {
    expect(detectWorkflow('analyze the codebase for patterns')).toBe('research');
    expect(detectWorkflow('read file for analysis')).toBe('research');
  });

  it('detectWorkflow identifies coding tasks', () => {
    expect(detectWorkflow('implement JWT auth middleware')).toBe('coding');
    expect(detectWorkflow('fix the bug in login handler')).toBe('coding');
  });

  it('detectWorkflow defaults to general', () => {
    expect(detectWorkflow('hello world')).toBe('general');
  });

  it('does not double-prefix', () => {
    const result = addWorkflowPrefix('research', '[research] already prefixed');
    expect(result).toBe('[research] already prefixed');
  });
});
