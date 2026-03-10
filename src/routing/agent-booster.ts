/**
 * AgentBooster — combines trivial edit detection + WASM transform to bypass agent dispatch.
 *
 * Called during routing: if trivial, bypass agent dispatch and apply transform directly.
 * Reports bypass decisions to metrics (for A/B tracking).
 * Fail-open: if WASM/JS transform fails, fall through to normal agent dispatch (ADR-001, ADR-007 F20).
 */

import type { TrivialEditDetector } from './trivial-edit-detector.js';
import type { WasmTransformEngine, TransformRequest } from './wasm-transform.js';

export interface BoostResult {
  /** Whether the edit was bypassed (trivial + transform succeeded). */
  readonly bypassed: boolean;
  /** The transformed output, if bypassed. */
  readonly output?: string;
  /** The detected edit type (e.g., 'typo-fix', 'comment-add'). */
  readonly editType: string;
  /** Whether WASM was used for the transform. */
  readonly wasmUsed?: boolean;
  /** Detection confidence. */
  readonly confidence: number;
}

export interface BoosterStats {
  readonly totalEvaluations: number;
  readonly bypassed: number;
  readonly fellThrough: number;
}

/** Minimal interface for metrics recording — matches MetricsCollector.recordMetric signature. */
export interface MetricsRecorderLike {
  recordMetric(sessionId: number | null, name: string, value: number | null, metadata?: Record<string, unknown>): void;
}

export class AgentBooster {
  private readonly detector: TrivialEditDetector;
  private readonly transformer: WasmTransformEngine;
  private readonly metrics: MetricsRecorderLike;
  private _totalEvaluations = 0;
  private _bypassed = 0;

  constructor(
    detector: TrivialEditDetector,
    transformer: WasmTransformEngine,
    metrics: MetricsRecorderLike,
  ) {
    this.detector = detector;
    this.transformer = transformer;
    this.metrics = metrics;
  }

  /**
   * Evaluate whether a task can be handled by the Agent Booster bypass.
   *
   * @param taskDescription - The task description from the route request
   * @param transform - Optional transform to apply if the edit is trivial.
   *   If not provided, the booster can detect triviality but cannot apply a transform.
   * @returns BoostResult indicating whether the bypass was applied
   */
  evaluate(taskDescription: string, transform?: TransformRequest): BoostResult {
    this._totalEvaluations++;

    // Step 1: Detect if trivial
    const detection = this.detector.detect(taskDescription);

    if (!detection.isTrivial) {
      this.recordMetric(0, detection.editType, 'not_trivial');
      return {
        bypassed: false,
        editType: detection.editType,
        confidence: detection.confidence,
      };
    }

    // Step 2: If no transform provided, can't bypass even though trivial
    if (!transform) {
      this.recordMetric(0, detection.editType, 'no_transform');
      return {
        bypassed: false,
        editType: detection.editType,
        confidence: detection.confidence,
      };
    }

    // Step 3: Apply transform (WASM or JS fallback)
    const result = this.transformer.transform(transform);

    if (!result.ok) {
      // Fail-open: transform failed, fall through to normal agent dispatch
      this.recordMetric(0, detection.editType, 'transform_failed:' + result.error);
      return {
        bypassed: false,
        editType: detection.editType,
        confidence: detection.confidence,
      };
    }

    // Success: trivial edit bypassed
    this._bypassed++;
    this.recordMetric(1, detection.editType, 'bypassed', result.wasmUsed);
    return {
      bypassed: true,
      output: result.output,
      editType: detection.editType,
      wasmUsed: result.wasmUsed,
      confidence: detection.confidence,
    };
  }

  getStats(): BoosterStats {
    return {
      totalEvaluations: this._totalEvaluations,
      bypassed: this._bypassed,
      fellThrough: this._totalEvaluations - this._bypassed,
    };
  }

  private recordMetric(value: number, editType: string, reason: string, wasmUsed?: boolean): void {
    try {
      this.metrics.recordMetric(null, 'booster.bypass', value, {
        editType: editType === 'none' ? 'none' : editType,
        reason,
        ...(wasmUsed !== undefined && { wasmUsed }),
      });
    } catch {
      // Non-fatal: metrics recording failure should never block the booster
    }
  }
}
