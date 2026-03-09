import { describe, it, expect } from 'vitest';
import { transformTrajectories, labelAgentType } from '../../src/etl/transform.js';
import type { ExtractedTrajectory } from '../../src/etl/extract.js';

/**
 * Tests for ETL Transform (ADR-008 Part 6).
 * Retroactive agent-type labeling + 0.7× confidence discount.
 */

describe('ETL Transform (ADR-008 Part 6)', () => {
  describe('agent-type labeling', () => {
    it('labels FACADE + high severity findings as facade-detector', () => {
      const label = labelAgentType({
        findingCount: 3,
        weightedSeverity: 10,
        depth: 'DEEP',
        categories: ['FACADE'],
        maxSeverity: 'HIGH',
      });
      expect(label).toBe('facade-detector');
    });

    it('labels FACADE + CRITICAL severity as facade-detector', () => {
      const label = labelAgentType({
        findingCount: 1,
        weightedSeverity: 4,
        depth: 'DEEP',
        categories: ['FACADE'],
        maxSeverity: 'CRITICAL',
      });
      expect(label).toBe('facade-detector');
    });

    it('labels zero findings + SURFACE depth as scanner', () => {
      const label = labelAgentType({
        findingCount: 0,
        weightedSeverity: 0,
        depth: 'SURFACE',
        categories: [],
        maxSeverity: null,
      });
      expect(label).toBe('scanner');
    });

    it('labels zero findings + DEEP depth as scanner (should have been triaged)', () => {
      const label = labelAgentType({
        findingCount: 0,
        weightedSeverity: 0,
        depth: 'DEEP',
        categories: [],
        maxSeverity: null,
      });
      expect(label).toBe('scanner');
    });

    it('labels CRITICAL severity findings as reader', () => {
      const label = labelAgentType({
        findingCount: 2,
        weightedSeverity: 8,
        depth: 'DEEP',
        categories: ['SECURITY'],
        maxSeverity: 'CRITICAL',
      });
      expect(label).toBe('reader');
    });

    it('labels INTEGRATION category as mapper', () => {
      const label = labelAgentType({
        findingCount: 1,
        weightedSeverity: 2,
        depth: 'MEDIUM',
        categories: ['INTEGRATION'],
        maxSeverity: 'MEDIUM',
      });
      expect(label).toBe('mapper');
    });

    it('labels ARCHITECTURE category as mapper', () => {
      const label = labelAgentType({
        findingCount: 1,
        weightedSeverity: 3,
        depth: 'MEDIUM',
        categories: ['ARCHITECTURE'],
        maxSeverity: 'HIGH',
      });
      expect(label).toBe('mapper');
    });

    it('labels all other patterns as reader (default)', () => {
      const label = labelAgentType({
        findingCount: 2,
        weightedSeverity: 5,
        depth: 'DEEP',
        categories: ['SECURITY', 'BUG'],
        maxSeverity: 'HIGH',
      });
      expect(label).toBe('reader');
    });
  });

  describe('confidence discount', () => {
    it('passes quality through without discount (discount applied by ColdStartSeeder)', () => {
      const input: ExtractedTrajectory[] = [{
        sessionId: 1,
        sessionName: 'S1',
        taskDescription: 'Analyze security',
        steps: [{
          filePath: 'src/auth.ts',
          fileSize: 500,
          depth: 'DEEP',
          linesRead: 400,
          findingCount: 2,
          weightedSeverity: 7,
          categories: ['SECURITY'],
        }],
        quality: 0.8,
      }];

      const result = transformTrajectories(input);

      expect(result[0].quality).toBeCloseTo(0.8, 3);
    });

    it('clamps quality to [0, 1]', () => {
      const input: ExtractedTrajectory[] = [{
        sessionId: 1,
        sessionName: 'S1',
        taskDescription: 'test',
        steps: [{
          filePath: 'a.ts', fileSize: 100, depth: 'DEEP',
          linesRead: 100, findingCount: 1, weightedSeverity: 4,
          categories: [],
        }],
        quality: 1.0,
      }];

      const result = transformTrajectories(input);

      expect(result[0].quality).toBeLessThanOrEqual(1.0);
      expect(result[0].quality).toBeGreaterThanOrEqual(0.0);
    });
  });

  describe('full transformation', () => {
    it('adds retroactiveAgentType to each step', () => {
      const input: ExtractedTrajectory[] = [{
        sessionId: 1,
        sessionName: 'S1',
        taskDescription: 'Review code',
        steps: [
          { filePath: 'a.ts', fileSize: 100, depth: 'DEEP', linesRead: 100, findingCount: 3, weightedSeverity: 10, categories: [] },
          { filePath: 'b.ts', fileSize: 50, depth: 'SURFACE', linesRead: 20, findingCount: 0, weightedSeverity: 0, categories: [] },
        ],
        quality: 0.6,
      }];

      const result = transformTrajectories(input);

      expect(result[0].steps[0].retroactiveAgentType).toBeDefined();
      expect(result[0].steps[1].retroactiveAgentType).toBe('scanner');
    });

    it('preserves all original trajectory fields', () => {
      const input: ExtractedTrajectory[] = [{
        sessionId: 42,
        sessionName: 'S42',
        taskDescription: 'Deep analysis',
        steps: [{
          filePath: 'x.ts', fileSize: 200, depth: 'DEEP',
          linesRead: 150, findingCount: 1, weightedSeverity: 4, categories: [],
        }],
        quality: 0.5,
      }];

      const result = transformTrajectories(input);

      expect(result[0].sessionId).toBe(42);
      expect(result[0].taskDescription).toBe('Deep analysis');
      expect(result[0].steps[0].filePath).toBe('x.ts');
    });

    it('handles empty input', () => {
      const result = transformTrajectories([]);
      expect(result).toHaveLength(0);
    });
  });
});
