/**
 * TrivialEditDetector — detects whether a task description describes a "trivial edit"
 * that can bypass full agent dispatch (ADR-001 Agent Booster).
 *
 * Conservative: when in doubt, returns isTrivial=false to let the full agent handle it.
 */

export interface TrivialEditResult {
  readonly isTrivial: boolean;
  readonly confidence: number;
  readonly editType: string;
}

interface PatternRule {
  readonly editType: string;
  readonly patterns: readonly RegExp[];
  readonly confidence: number;
  /** Negative patterns — if matched, reduce confidence to 0 (not trivial). */
  readonly negatives?: readonly RegExp[];
}

const RULES: readonly PatternRule[] = [
  {
    editType: 'typo-fix',
    patterns: [
      /\btypo\b/i,
      /\bspelling\b/i,
      /\bcorrect\s+spelling\b/i,
      /\bmisspell/i,
    ],
    confidence: 0.85,
  },
  {
    editType: 'comment-add',
    patterns: [
      /\badd\s+(a\s+)?comment\b/i,
      /\badd\s+jsdoc\b/i,
      /\badd\s+doc(umentation)?\s+(comment|string)\b/i,
      /\bcomment\s+explain/i,
    ],
    confidence: 0.8,
  },
  {
    editType: 'import-add',
    patterns: [
      /\badd\s+import\b/i,
      /\bimport\s+.*\s+from\b/i,
      /\bsort\s+import/i,
      /\borganiz(e|ing)\s+import/i,
    ],
    confidence: 0.8,
  },
  {
    editType: 'rename',
    patterns: [
      /\brename\s+(variable|function|method|class|const|let|param)/i,
      /\brename\s+\w+\s+to\s+\w+/i,
    ],
    confidence: 0.75,
    negatives: [/across\s+\d+\s+files/i, /\brefactor\b/i],
  },
  {
    editType: 'formatting',
    patterns: [
      /\bformat\b/i,
      /\bprettier\b/i,
      /\bwhitespace\b/i,
      /\btrailing\s+whitespace\b/i,
      /\bindentation\b/i,
      /\blint\s*(error|fix|issue)/i,
      /\bfix\s+lint\b/i,
    ],
    confidence: 0.85,
  },
  {
    editType: 'remove-unused',
    patterns: [
      /\bremove\s+unused\b/i,
      /\bdelete\s+unused\b/i,
      /\bremove\s+dead\s+code\b/i,
      /\bunused\s+import/i,
    ],
    confidence: 0.8,
  },
];

/** Patterns indicating the task is NOT trivial, regardless of other matches. */
const ANTI_TRIVIAL: readonly RegExp[] = [
  /\bimplement\b/i,
  /\barchitect/i,
  /\bdesign\b/i,
  /\bmigrat/i,
  /\brefactor\b/i,
  /\bsecurity\b/i,
  /\baudit\b/i,
  /\bperformance\b/i,
  /\bwrite\s+(unit|integration|e2e)\s+test/i,
  /\brace\s+condition/i,
  /\bconcurren/i,
  /\bacross\s+\d+\s+files/i,
  /\b(all|every|multiple)\s+(api\s+)?endpoint/i,
  /\bOAuth/i,
  /\bJWT\b/i,
  /\bconnection\s+pool/i,
  /\bmicroservice/i,
];

export class TrivialEditDetector {
  detect(taskDescription: string): TrivialEditResult {
    if (!taskDescription || taskDescription.trim().length === 0) {
      return { isTrivial: false, confidence: 0, editType: 'none' };
    }

    // Check anti-trivial patterns first
    for (const anti of ANTI_TRIVIAL) {
      if (anti.test(taskDescription)) {
        return { isTrivial: false, confidence: 0.1, editType: 'none' };
      }
    }

    // Check each rule
    for (const rule of RULES) {
      const matched = rule.patterns.some(p => p.test(taskDescription));
      if (!matched) continue;

      // Check rule-level negatives
      if (rule.negatives?.some(n => n.test(taskDescription))) {
        return { isTrivial: false, confidence: 0.2, editType: rule.editType };
      }

      return {
        isTrivial: true,
        confidence: rule.confidence,
        editType: rule.editType,
      };
    }

    // No match — conservative default
    return { isTrivial: false, confidence: 0.1, editType: 'none' };
  }
}
