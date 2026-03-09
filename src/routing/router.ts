import type { RouteRequest, RouteResponse, HarnessDb } from '../shared/types.js';
import type { PriorAdjustment } from './routing-priors.js';
import { NativeAccelerator } from '../sidecar/native-accelerator.js';
import { hashEmbed } from '../shared/hash-embed.js';

/**
 * HarnessRouter — wraps @ruvector/router VectorDb for semantic routing.
 * Falls back to keyword-based tier selection when native router unavailable (ADR-004).
 *
 * When native is available:
 *   1. Embed task description → 384-dim vector (simple hash embedding for now)
 *   2. HNSW search against known intent vectors
 *   3. If score ≥ 0.7 → use learned route
 *   4. Else → fall back to keyword matching
 *
 * When native is unavailable:
 *   - Pure keyword matching against tier patterns
 */

// Keyword patterns for fallback routing (from ModelRouter complexity analysis)
const OPUS_PATTERNS = [
  'architect', 'security', 'design', 'refactor large', 'migration',
  'performance audit', 'threat model', 'system design', 'complex',
  'critical', 'production', 'deployment',
];

const HAIKU_PATTERNS = [
  'format', 'lint', 'rename', 'typo', 'comment', 'simple',
  'trivial', 'whitespace', 'import', 'sort', 'move file',
  'add log', 'remove unused',
];

// Everything else → sonnet

interface VectorDbLike {
  insert(id: string, vector: Float32Array): void;
  search(vector: Float32Array, topK: number): Array<{ id: string; score: number }>;
  count(): number;
}

interface RouterStats {
  readonly totalRoutes: number;
  readonly nativeRoutes: number;
  readonly fallbackRoutes: number;
  readonly vectorCount: number;
}

export class HarnessRouter {
  private vectorDb: VectorDbLike | null = null;
  private readonly accelerator: NativeAccelerator;
  private readonly harnessDb: HarnessDb;
  private readonly categoryOverrides = new Map<string, string>();
  private totalRoutes = 0;
  private nativeRoutes = 0;
  private fallbackRoutes = 0;

  constructor(accelerator: NativeAccelerator, harnessDb: HarnessDb) {
    this.accelerator = accelerator;
    this.harnessDb = harnessDb;
  }

  async initialize(): Promise<void> {
    const routerMod = this.accelerator.getNativeModule<{
      VectorDb: new (opts: { dimensions: number }) => VectorDbLike;
    }>('router');

    if (routerMod?.VectorDb) {
      try {
        this.vectorDb = new routerMod.VectorDb({ dimensions: 384 });
        this.seedIntentVectors();
      } catch {
        this.vectorDb = null;
      }
    }
  }

  /**
   * Seed the HNSW index with known intent vectors for the three tiers.
   * These are simple hash-based embeddings of representative task descriptions.
   * In production, these would be replaced by ONNX model embeddings.
   */
  private seedIntentVectors(): void {
    if (!this.vectorDb) return;

    const intents: Array<{ id: string; text: string }> = [
      // Opus intents
      { id: 'opus:architecture', text: 'design system architecture for microservices' },
      { id: 'opus:security', text: 'security audit and threat modeling analysis' },
      { id: 'opus:refactor', text: 'refactor large complex codebase with breaking changes' },
      { id: 'opus:migration', text: 'database migration and schema design for production' },
      { id: 'opus:performance', text: 'performance audit and critical optimization' },
      // Sonnet intents
      { id: 'sonnet:implement', text: 'implement new feature with tests' },
      { id: 'sonnet:bugfix', text: 'fix bug in existing code module' },
      { id: 'sonnet:test', text: 'write unit and integration tests' },
      { id: 'sonnet:review', text: 'review code changes and suggest improvements' },
      { id: 'sonnet:docs', text: 'write documentation for api endpoints' },
      // Haiku intents
      { id: 'haiku:format', text: 'format code and fix linting errors' },
      { id: 'haiku:rename', text: 'rename variable across files' },
      { id: 'haiku:typo', text: 'fix typo in string literal' },
      { id: 'haiku:import', text: 'sort and organize import statements' },
      { id: 'haiku:comment', text: 'add comment to explain simple logic' },
    ];

    for (const intent of intents) {
      this.vectorDb.insert(intent.id, hashEmbed(intent.text));
    }
  }

  route(request: RouteRequest): RouteResponse {
    this.totalRoutes++;

    // Check category overrides from prior adjustments (ADR-004 Part 9)
    // Overrides are keyed by task_category (from divergence data), not agentType
    const overrideKey = request.taskCategory ?? request.agentType;
    if (overrideKey && this.categoryOverrides.has(overrideKey)) {
      const overrideModel = this.categoryOverrides.get(overrideKey)!;
      const tier = modelToTier(overrideModel);
      this.nativeRoutes++;
      return {
        model: overrideModel,
        confidence: 0.6,
        reason: `prior-override:${overrideKey}`,
        tier,
      };
    }

    // Try native HNSW routing first
    if (this.vectorDb) {
      const embedding = hashEmbed(request.taskDescription);
      const results = this.vectorDb.search(embedding, 3);

      if (results.length > 0) {
        const best = results[0]!;
        // VectorDb returns distance (lower = more similar), convert to similarity
        const similarity = 1 / (1 + best.score);

        if (similarity >= 0.7) {
          this.nativeRoutes++;
          const tier = extractTier(best.id);
          return {
            model: tierToModel(tier),
            confidence: Math.round(similarity * 100) / 100,
            reason: `hnsw:${best.id}`,
            tier,
          };
        }
      }
    }

    // Fall back to keyword matching
    this.fallbackRoutes++;
    return this.keywordRoute(request);
  }

  private keywordRoute(request: RouteRequest): RouteResponse {
    const desc = request.taskDescription.toLowerCase();

    for (const pattern of OPUS_PATTERNS) {
      if (desc.includes(pattern)) {
        return {
          model: 'claude-opus-4-6',
          confidence: 0.3,
          reason: `keyword:${pattern}`,
          tier: 'opus',
        };
      }
    }

    for (const pattern of HAIKU_PATTERNS) {
      if (desc.includes(pattern)) {
        return {
          model: 'claude-haiku-4-5-20251001',
          confidence: 0.3,
          reason: `keyword:${pattern}`,
          tier: 'haiku',
        };
      }
    }

    // Default: sonnet (ADR-003 §Router-4: default confidence 0.5)
    return {
      model: 'claude-sonnet-4-6',
      confidence: 0.5,
      reason: 'default',
      tier: 'sonnet',
    };
  }

  /**
   * Register a learned pattern centroid as a router intent vector (ADR-003 Part 7).
   * Called by PatternRegistrar after SONA background learning extracts patterns.
   */
  addIntent(id: string, vector: Float32Array): boolean {
    if (!this.vectorDb) return false;
    try {
      this.vectorDb.insert(id, vector);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Apply prior adjustments from RoutingPriorUpdater (ADR-004 Part 9).
   * Stores category→model overrides used by route() to prefer Claude's chosen model
   * when divergence data shows Claude outperforms the router for that category.
   */
  applyPriorAdjustments(adjustments: ReadonlyArray<PriorAdjustment>): void {
    for (const adj of adjustments) {
      if (adj.qualityDelta > 0) {
        this.categoryOverrides.set(adj.category, adj.suggestedModel);
      }
    }
  }

  getVectorCount(): number {
    return this.vectorDb?.count() ?? 0;
  }

  getStats(): RouterStats {
    return {
      totalRoutes: this.totalRoutes,
      nativeRoutes: this.nativeRoutes,
      fallbackRoutes: this.fallbackRoutes,
      vectorCount: this.vectorDb?.count() ?? 0,
    };
  }
}

/** Extract tier from intent id like "opus:architecture" */
function extractTier(id: string): 'haiku' | 'sonnet' | 'opus' {
  const tier = id.split(':')[0];
  if (tier === 'opus' || tier === 'haiku' || tier === 'sonnet') return tier;
  return 'sonnet';
}

function tierToModel(tier: 'haiku' | 'sonnet' | 'opus'): string {
  switch (tier) {
    case 'opus': return 'claude-opus-4-6';
    case 'haiku': return 'claude-haiku-4-5-20251001';
    case 'sonnet': return 'claude-sonnet-4-6';
  }
}

function modelToTier(model: string): 'haiku' | 'sonnet' | 'opus' {
  if (model.includes('opus')) return 'opus';
  if (model.includes('haiku')) return 'haiku';
  return 'sonnet';
}

