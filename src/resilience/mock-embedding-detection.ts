interface Embedder {
  embed(text: string): Float32Array;
}

interface EmbeddingQualityResult {
  readonly valid: boolean;
  readonly relatedSimilarity: number;
  readonly unrelatedSimilarity: number;
}

/**
 * Verify embedding quality at startup (ADR-007 Part 4).
 *
 * Hash-based embeddings produce random routing. This sanity check
 * verifies that related texts get higher similarity than unrelated ones.
 * If it fails, learned routing is blocked — sidecar operates at Level 2.
 */
export function verifyEmbeddingQuality(embedder: Embedder): EmbeddingQualityResult {
  const auth = embedder.embed('authentication system');
  const login = embedder.embed('user login flow');
  const random = embedder.embed('quantum flux capacitor');

  const relatedSim = cosineSimilarity(auth, login);
  const unrelatedSim = cosineSimilarity(auth, random);

  return {
    valid: relatedSim > 0.3 && relatedSim > unrelatedSim + 0.1,
    relatedSimilarity: relatedSim,
    unrelatedSimilarity: unrelatedSim,
  };
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}
