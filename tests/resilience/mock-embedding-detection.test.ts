import { describe, it, expect } from 'vitest';
import { verifyEmbeddingQuality } from '../../src/resilience/mock-embedding-detection.js';

describe('verifyEmbeddingQuality', () => {
  it('passes for embeddings where related > unrelated similarity', () => {
    const mockEmbedder = {
      embed: (text: string) => {
        // Simulate real embeddings: similar texts get similar vectors
        if (text.includes('auth') || text.includes('login')) {
          return new Float32Array([0.8, 0.6, 0.1, 0.0]);
        }
        return new Float32Array([0.1, 0.2, 0.9, 0.8]);
      },
    };
    const result = verifyEmbeddingQuality(mockEmbedder);
    expect(result.valid).toBe(true);
  });

  it('fails for constant/degenerate embeddings', () => {
    const mockEmbedder = {
      embed: (_text: string) => {
        // Degenerate: all texts produce the same vector
        return new Float32Array([0.5, 0.5, 0.5, 0.5]);
      },
    };
    const result = verifyEmbeddingQuality(mockEmbedder);
    // Same vector for all → related and unrelated similarity are equal
    // relatedSim is NOT > unrelatedSim + 0.1
    expect(result.valid).toBe(false);
  });

  it('returns similarity scores in result', () => {
    const mockEmbedder = {
      embed: (text: string) => {
        if (text.includes('auth') || text.includes('login')) {
          return new Float32Array([0.8, 0.6, 0.1, 0.0]);
        }
        return new Float32Array([0.1, 0.2, 0.9, 0.8]);
      },
    };
    const result = verifyEmbeddingQuality(mockEmbedder);
    expect(result.relatedSimilarity).toBeGreaterThan(0);
    expect(result.unrelatedSimilarity).toBeDefined();
  });
});
