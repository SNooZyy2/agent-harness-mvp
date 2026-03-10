/**
 * Mock embedding detection (ADR-007 Part 2, K34).
 *
 * Hash-based embeddings from enhanced-embeddings.ts produce non-semantic vectors.
 * This sanity check verifies that related terms are more similar than unrelated ones.
 * If the check fails, learned routing is blocked — sidecar operates at Level 2 (static).
 */

type Embedder = (text: string) => Float32Array | Promise<Float32Array>;

/**
 * Verify embedding quality by comparing cosine similarity of related vs unrelated terms.
 * Returns true if embeddings show semantic awareness (related > 0.3 and related > unrelated + 0.1).
 * Async per ADR-007 Part 2 spec (embedder may be async in future with ONNX).
 */
export async function verifyEmbeddingQuality(embed: Embedder): Promise<boolean> {
  const auth = await embed('authentication system');
  const login = await embed('user login flow');
  const random = await embed('quantum flux capacitor');

  const relatedSim = cosineSimilarity(auth, login);
  const unrelatedSim = cosineSimilarity(auth, random);

  return relatedSim > 0.3 && relatedSim > unrelatedSim + 0.1;
}

/** Cosine similarity between two vectors. Returns 0 for zero-norm vectors. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}
