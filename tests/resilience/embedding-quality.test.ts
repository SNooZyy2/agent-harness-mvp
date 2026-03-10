import { describe, it, expect } from 'vitest';
import { verifyEmbeddingQuality, cosineSimilarity } from '../../src/resilience/embedding-quality.js';
import { hashEmbed } from '../../src/shared/hash-embed.js';

describe('Embedding Quality Verification (ADR-007 Part 2, M6)', () => {
  it('cosineSimilarity returns 1.0 for identical vectors', () => {
    const a = new Float32Array([1, 0, 0]);
    expect(cosineSimilarity(a, a)).toBeCloseTo(1.0, 5);
  });

  it('cosineSimilarity returns 0 for orthogonal vectors', () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([0, 1, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0, 5);
  });

  it('cosineSimilarity returns 0 for zero-norm vectors', () => {
    const a = new Float32Array([0, 0, 0]);
    const b = new Float32Array([1, 0, 0]);
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it('cosineSimilarity returns 0 for mismatched lengths', () => {
    const a = new Float32Array([1, 0]);
    const b = new Float32Array([1, 0, 0]);
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it('detects hash-based embeddings as non-semantic (fails sanity check)', async () => {
    // hashEmbed is deterministic hash-based, not semantic — should fail the check
    const result = await verifyEmbeddingQuality(hashEmbed);
    expect(result).toBe(false);
  });

  it('passes with a mock semantic embedder', async () => {
    // Create a fake embedder where related terms produce similar vectors
    const fakeEmbed = (text: string): Float32Array => {
      const vec = new Float32Array(384);
      if (text.includes('authentication') || text.includes('login')) {
        vec[0] = 0.9;
        vec[1] = 0.4;
        vec[2] = 0.1;
      } else {
        vec[0] = 0.1;
        vec[1] = 0.1;
        vec[2] = 0.9;
      }
      // L2 normalize
      let norm = 0;
      for (let i = 0; i < vec.length; i++) norm += vec[i]! * vec[i]!;
      norm = Math.sqrt(norm);
      if (norm > 0) for (let i = 0; i < vec.length; i++) vec[i] /= norm;
      return vec;
    };
    expect(await verifyEmbeddingQuality(fakeEmbed)).toBe(true);
  });

  it('fails when related and unrelated have similar cosine similarity', async () => {
    // An embedder where everything is equally similar → not semantic
    const constantEmbed = (_text: string): Float32Array => {
      const vec = new Float32Array(384);
      vec[0] = 1.0;
      return vec;
    };
    // All pairs have similarity 1.0, so related > unrelated + 0.1 fails
    expect(await verifyEmbeddingQuality(constantEmbed)).toBe(false);
  });
});
