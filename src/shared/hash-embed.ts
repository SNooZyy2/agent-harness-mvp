/**
 * Deterministic hash-based embedding for task descriptions (ADR-004).
 * Produces a 384-dim vector via FNV-1a character n-gram hashing.
 * NOT semantic — purely for HNSW structural similarity.
 * Will be replaced by ONNX model embeddings when available.
 */

const DIMS = 384;

/** Returns a Float32Array suitable for VectorDb insertion. */
export function hashEmbed(text: string): Float32Array {
  const vec = new Float32Array(DIMS);
  const normalized = text.toLowerCase().trim();

  for (let i = 0; i < normalized.length; i++) {
    let hash = 2166136261;
    const end = Math.min(i + 5, normalized.length);
    for (let j = i; j < end; j++) {
      hash ^= normalized.charCodeAt(j);
      hash = Math.imul(hash, 16777619);
    }
    const idx = Math.abs(hash) % DIMS;
    vec[idx] += 1.0;
  }

  l2Normalize(vec);
  return vec;
}

/** Returns a plain number[] suitable for SonaEngine.beginTrajectory(). */
export function hashActivations(text: string): number[] {
  const vec = new Array<number>(DIMS).fill(0);
  const normalized = text.toLowerCase().trim();

  for (let i = 0; i < normalized.length; i++) {
    let hash = 2166136261;
    const end = Math.min(i + 5, normalized.length);
    for (let j = i; j < end; j++) {
      hash ^= normalized.charCodeAt(j);
      hash = Math.imul(hash, 16777619);
    }
    const idx = Math.abs(hash) % DIMS;
    vec[idx] += 1.0;
  }

  let norm = 0;
  for (let i = 0; i < DIMS; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < DIMS; i++) vec[i] /= norm;
  }

  return vec;
}

function l2Normalize(vec: Float32Array): void {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  }
}
