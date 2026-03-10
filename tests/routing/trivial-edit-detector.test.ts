import { describe, it, expect } from 'vitest';
import { TrivialEditDetector } from '../../src/routing/trivial-edit-detector.js';

describe('TrivialEditDetector', () => {
  const detector = new TrivialEditDetector();

  describe('typo fixes', () => {
    it('detects simple typo fix as trivial', () => {
      const result = detector.detect('fix typo in variable name');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('typo-fix');
      expect(result.confidence).toBeGreaterThanOrEqual(0.7);
    });

    it('detects spelling correction as trivial', () => {
      const result = detector.detect('correct spelling of "recieve" to "receive"');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('typo-fix');
    });
  });

  describe('comment additions', () => {
    it('detects adding a comment as trivial', () => {
      const result = detector.detect('add a comment explaining the retry logic');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('comment-add');
    });

    it('detects JSDoc addition as trivial', () => {
      const result = detector.detect('add jsdoc to the processOrder function');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('comment-add');
    });
  });

  describe('import additions', () => {
    it('detects adding an import as trivial', () => {
      const result = detector.detect('add import for useState from react');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('import-add');
    });

    it('detects organizing imports as trivial', () => {
      const result = detector.detect('sort import statements alphabetically');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('import-add');
    });
  });

  describe('simple renames', () => {
    it('detects variable rename as trivial', () => {
      const result = detector.detect('rename variable foo to bar');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('rename');
    });

    it('detects function rename as trivial', () => {
      const result = detector.detect('rename function getData to fetchData');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('rename');
    });
  });

  describe('formatting/whitespace', () => {
    it('detects formatting as trivial', () => {
      const result = detector.detect('format the file with prettier');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('formatting');
    });

    it('detects whitespace cleanup as trivial', () => {
      const result = detector.detect('remove trailing whitespace');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('formatting');
    });

    it('detects lint fix as trivial', () => {
      const result = detector.detect('fix lint errors in utils.ts');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('formatting');
    });
  });

  describe('remove unused code', () => {
    it('detects removing unused import as trivial', () => {
      const result = detector.detect('remove unused import of lodash');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('remove-unused');
    });

    it('detects removing dead code as trivial', () => {
      const result = detector.detect('remove unused variable declaration');
      expect(result.isTrivial).toBe(true);
      expect(result.editType).toBe('remove-unused');
    });
  });

  describe('non-trivial tasks are NOT bypassed', () => {
    it('does not mark feature implementation as trivial', () => {
      const result = detector.detect('implement user authentication with JWT tokens');
      expect(result.isTrivial).toBe(false);
      expect(result.confidence).toBeLessThan(0.5);
    });

    it('does not mark bug fix as trivial', () => {
      const result = detector.detect('fix race condition in the payment processing module');
      expect(result.isTrivial).toBe(false);
    });

    it('does not mark refactoring as trivial', () => {
      const result = detector.detect('refactor the database layer to use connection pooling');
      expect(result.isTrivial).toBe(false);
    });

    it('does not mark architecture design as trivial', () => {
      const result = detector.detect('design system architecture for microservices migration');
      expect(result.isTrivial).toBe(false);
    });

    it('does not mark test writing as trivial', () => {
      const result = detector.detect('write integration tests for the API endpoints');
      expect(result.isTrivial).toBe(false);
    });

    it('does not mark security audit as trivial', () => {
      const result = detector.detect('security audit of authentication module');
      expect(result.isTrivial).toBe(false);
    });

    it('does not mark multi-file changes as trivial', () => {
      const result = detector.detect('update all API endpoints to return proper error codes across 15 files');
      expect(result.isTrivial).toBe(false);
    });
  });

  describe('conservative defaults', () => {
    it('returns not trivial for ambiguous tasks', () => {
      const result = detector.detect('update the system');
      expect(result.isTrivial).toBe(false);
    });

    it('returns not trivial for empty description', () => {
      const result = detector.detect('');
      expect(result.isTrivial).toBe(false);
      expect(result.confidence).toBe(0);
    });

    it('always returns confidence between 0 and 1', () => {
      const tasks = [
        'fix typo', 'implement auth', 'add comment', 'refactor everything',
        'rename variable', 'design architecture',
      ];
      for (const task of tasks) {
        const result = detector.detect(task);
        expect(result.confidence).toBeGreaterThanOrEqual(0);
        expect(result.confidence).toBeLessThanOrEqual(1);
      }
    });
  });
});
