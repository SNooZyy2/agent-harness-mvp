import { describe, it, expect } from 'vitest';
import { WorkflowDetector } from '../../src/routing/workflow-detector.js';

describe('WorkflowDetector (ADR-007 Part 4, J30)', () => {
  const detector = new WorkflowDetector();

  describe('research keyword detection', () => {
    it('detects "analyze" as research', () => {
      expect(detector.detect('analyze code patterns in src/')).toBe('research');
    });

    it('detects "read" as research', () => {
      expect(detector.detect('Read src/sona/engine.rs for pattern analysis')).toBe('research');
    });

    it('detects "investigate" as research', () => {
      expect(detector.detect('investigate memory leak in production')).toBe('research');
    });

    it('detects "review" as research', () => {
      expect(detector.detect('review the security audit results')).toBe('research');
    });

    it('detects "audit" as research', () => {
      expect(detector.detect('audit the codebase for vulnerabilities')).toBe('research');
    });

    it('detects "examine" as research', () => {
      expect(detector.detect('examine the database schema design')).toBe('research');
    });
  });

  describe('coding keyword detection', () => {
    it('detects "implement" as coding', () => {
      expect(detector.detect('implement JWT auth middleware')).toBe('coding');
    });

    it('detects "fix" as coding', () => {
      expect(detector.detect('fix the null pointer exception in parser')).toBe('coding');
    });

    it('detects "build" as coding', () => {
      expect(detector.detect('build the REST API endpoints')).toBe('coding');
    });

    it('detects "create" as coding', () => {
      expect(detector.detect('create a new database migration')).toBe('coding');
    });

    it('detects "refactor" as coding', () => {
      expect(detector.detect('refactor the authentication module')).toBe('coding');
    });

    it('detects "add" as coding', () => {
      expect(detector.detect('add error handling to the API layer')).toBe('coding');
    });
  });

  describe('case insensitivity', () => {
    it('detects uppercase keywords', () => {
      expect(detector.detect('ANALYZE security vulnerabilities')).toBe('research');
    });

    it('detects mixed case keywords', () => {
      expect(detector.detect('Implement the new feature')).toBe('coding');
    });
  });

  describe('unknown / ambiguous detection', () => {
    it('returns unknown for descriptions with no matching keywords', () => {
      expect(detector.detect('hello world')).toBe('unknown');
    });

    it('returns unknown for empty description', () => {
      expect(detector.detect('')).toBe('unknown');
    });
  });

  describe('prefix prepending', () => {
    it('prepends [research] for research tasks', () => {
      expect(detector.addPrefix('analyze code patterns')).toBe('[research] analyze code patterns');
    });

    it('prepends [coding] for coding tasks', () => {
      expect(detector.addPrefix('implement new feature')).toBe('[coding] implement new feature');
    });

    it('does not prepend for unknown workflow', () => {
      expect(detector.addPrefix('hello world')).toBe('hello world');
    });

    it('does not double-prefix already prefixed descriptions', () => {
      expect(detector.addPrefix('[research] analyze code')).toBe('[research] analyze code');
    });
  });

  describe('prefix extraction', () => {
    it('extracts research prefix', () => {
      const result = detector.extractPrefix('[research] analyze code');
      expect(result.workflow).toBe('research');
      expect(result.original).toBe('analyze code');
    });

    it('extracts coding prefix', () => {
      const result = detector.extractPrefix('[coding] implement feature');
      expect(result.workflow).toBe('coding');
      expect(result.original).toBe('implement feature');
    });

    it('returns unknown for unprefixed description', () => {
      const result = detector.extractPrefix('hello world');
      expect(result.workflow).toBe('unknown');
      expect(result.original).toBe('hello world');
    });
  });

  describe('two tasks with different workflows get different prefixes', () => {
    it('research and coding tasks get different prefixes', () => {
      const researchTask = 'analyze the authentication flow';
      const codingTask = 'implement the authentication flow';

      const researchPrefixed = detector.addPrefix(researchTask);
      const codingPrefixed = detector.addPrefix(codingTask);

      expect(researchPrefixed).toBe('[research] analyze the authentication flow');
      expect(codingPrefixed).toBe('[coding] implement the authentication flow');
      expect(researchPrefixed).not.toBe(codingPrefixed);
    });
  });
});
