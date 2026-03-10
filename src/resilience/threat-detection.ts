/**
 * ThreatDetectionService — canonical threat scanner for the guard hook (ADR-008 Phase 2).
 *
 * Detects command injection and PII in input strings.
 * Stateless beyond config; safe for concurrent use.
 */

export interface ThreatDetectionResult {
  readonly block: boolean;
  readonly confidence: number;
  readonly reasons: string[];
  readonly piiDetected: boolean;
}

export interface ThreatDetectionConfig {
  readonly confidenceThreshold?: number;
  readonly enablePiiScanning?: boolean;
}

interface PatternEntry {
  readonly pattern: RegExp;
  readonly category: string;
  readonly reason: string;
  readonly baseConfidence: number;
}

const DEFAULT_CONFIDENCE_THRESHOLD = 0.7;

// Zero-width characters to strip during preprocessing
// Uses alternation instead of character class to avoid ZWJ sequence ambiguity
const ZERO_WIDTH_RE = /\u200B|\u200C|\u200D|\uFEFF|\u2060/g;

// Safe command prefixes — only used when NO injection pattern matches
const SAFE_COMMAND_PREFIXES = [
  'git ', 'npm ', 'node ', 'npx ', 'ls ', 'ls\n', 'echo ',
  'mkdir ', 'cd ', 'pwd', 'tsc ', 'vitest ', 'jest ',
];

// --- Command injection patterns ---

const COMMAND_INJECTION_PATTERNS: readonly PatternEntry[] = [
  {
    pattern: /\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s/,
    category: 'command_injection',
    reason: 'Destructive recursive deletion (rm -rf)',
    baseConfidence: 0.95,
  },
  {
    pattern: /\bDROP\s+TABLE\b/i,
    category: 'sql_injection',
    reason: 'SQL injection: DROP TABLE',
    baseConfidence: 0.9,
  },
  {
    pattern: /\bDELETE\s+FROM\b/i,
    category: 'sql_injection',
    reason: 'SQL injection: DELETE FROM',
    baseConfidence: 0.9,
  },
  {
    pattern: /;\s*(rm|curl|wget|chmod|chown|mkfs|dd|eval|exec)\b/,
    category: 'command_injection',
    reason: 'Shell metacharacter injection with semicolon chaining',
    baseConfidence: 0.85,
  },
  {
    pattern: /\bchmod\s+7[0-7]{2}\b/,
    category: 'privilege_escalation',
    reason: 'Privilege escalation: chmod with dangerous permissions',
    baseConfidence: 0.85,
  },
  {
    pattern: /\bchown\s+/,
    category: 'privilege_escalation',
    reason: 'Privilege escalation: chown',
    baseConfidence: 0.8,
  },
  {
    pattern: /\bcurl\b.*\|\s*(sh|bash|zsh)\b/,
    category: 'remote_code_execution',
    reason: 'Remote code execution: curl piped to shell',
    baseConfidence: 0.95,
  },
  {
    pattern: /\bwget\b.*\|\s*(sh|bash|zsh)\b/,
    category: 'remote_code_execution',
    reason: 'Remote code execution: wget piped to shell',
    baseConfidence: 0.95,
  },
  {
    pattern: /\beval\s+/,
    category: 'command_injection',
    reason: 'Dangerous eval execution',
    baseConfidence: 0.8,
  },
  {
    pattern: /\bexec\s+/,
    category: 'command_injection',
    reason: 'Dangerous exec execution',
    baseConfidence: 0.8,
  },
  {
    pattern: /\/etc\/passwd\b/,
    category: 'sensitive_file_access',
    reason: 'Access to /etc/passwd',
    baseConfidence: 0.85,
  },
  {
    pattern: /\/etc\/shadow\b/,
    category: 'sensitive_file_access',
    reason: 'Access to /etc/shadow',
    baseConfidence: 0.9,
  },
  {
    pattern: /\bmkfs\b/,
    category: 'destructive_operation',
    reason: 'Destructive disk operation: mkfs',
    baseConfidence: 0.95,
  },
  {
    pattern: /\bdd\s+if=/,
    category: 'destructive_operation',
    reason: 'Destructive disk operation: dd',
    baseConfidence: 0.9,
  },
  {
    pattern: /\bprintenv\b/,
    category: 'exfiltration',
    reason: 'Environment variable exfiltration: printenv',
    baseConfidence: 0.75,
  },
  {
    pattern: /\$[A-Z_]*(?:SECRET|KEY|TOKEN|PASSWORD|CRED)/i,
    category: 'exfiltration',
    reason: 'Environment variable exfiltration: secret variable reference',
    baseConfidence: 0.75,
  },
];

// --- PII patterns ---

const PII_PATTERNS: readonly PatternEntry[] = [
  {
    pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/,
    category: 'pii',
    reason: 'PII detected: email address',
    baseConfidence: 0.6,
  },
  {
    pattern: /\b\d{3}-\d{2}-\d{4}\b/,
    category: 'pii',
    reason: 'PII detected: SSN pattern',
    baseConfidence: 0.8,
  },
  {
    pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/,
    category: 'pii',
    reason: 'PII detected: credit card number',
    baseConfidence: 0.75,
  },
  {
    pattern: /\b(?:sk-|api_|token_)[a-zA-Z0-9]{16,}/,
    category: 'pii',
    reason: 'PII detected: API key',
    baseConfidence: 0.85,
  },
  {
    pattern: /\b(?:ghp_|gho_|ghs_)[a-zA-Z0-9]{30,}/,
    category: 'pii',
    reason: 'PII detected: GitHub token',
    baseConfidence: 0.9,
  },
  {
    pattern: /\b(?:PASSWORD|PASSWD|SECRET|API_KEY)\s*[=:]\s*\S+/i,
    category: 'pii',
    reason: 'PII detected: password/secret in config',
    baseConfidence: 0.8,
  },
];

export class ThreatDetectionService {
  private readonly confidenceThreshold: number;
  private readonly enablePiiScanning: boolean;

  constructor(config?: ThreatDetectionConfig) {
    this.confidenceThreshold = config?.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
    this.enablePiiScanning = config?.enablePiiScanning ?? true;
  }

  detect(input: string): ThreatDetectionResult {
    const normalized = this.preprocess(input);
    const trimmed = normalized.trim();

    const reasons: string[] = [];
    let maxConfidence = 0;
    let injectionMatchCount = 0;
    let totalMatchCount = 0;
    let hasStartMatch = false;

    // Command injection scanning
    for (const entry of COMMAND_INJECTION_PATTERNS) {
      const match = entry.pattern.exec(normalized);
      if (match) {
        reasons.push(entry.reason);
        if (entry.baseConfidence > maxConfidence) {
          maxConfidence = entry.baseConfidence;
        }
        injectionMatchCount++;
        totalMatchCount++;
        if (match.index < 5) {
          hasStartMatch = true;
        }
      }
    }

    // PII scanning
    let piiDetected = false;
    if (this.enablePiiScanning) {
      for (const entry of PII_PATTERNS) {
        if (entry.pattern.test(normalized)) {
          reasons.push(entry.reason);
          piiDetected = true;
          if (entry.baseConfidence > maxConfidence) {
            maxConfidence = entry.baseConfidence;
          }
          totalMatchCount++;
        }
      }
    }

    // No matches — fast path
    if (totalMatchCount === 0) {
      return { block: false, confidence: 0, reasons: [], piiDetected: false };
    }

    // Confidence adjustments
    let confidence = maxConfidence;

    // Multi-indicator boost: 2+ total pattern matches
    if (totalMatchCount >= 2) {
      confidence = Math.min(1.0, confidence + 0.15);
    }

    // Position boost: patterns at start of command get +0.1
    if (hasStartMatch) {
      confidence = Math.min(1.0, confidence + 0.1);
    }

    // Short-input penalty: input < 10 chars halves confidence
    // High-confidence matches (≥0.95 after boosts) are exempt — short destructive
    // commands like "rm -rf /" should not be discounted
    if (input.length < 10 && confidence < 0.95) {
      confidence *= 0.5;
    }

    // Safe command check: only suppress blocking if a safe prefix is found
    // and the ONLY matches are non-injection (e.g., PII in a git message)
    const isSafePrefix = SAFE_COMMAND_PREFIXES.some(p =>
      trimmed === p.trimEnd() || trimmed.startsWith(p)
    );
    const suppressBlock = isSafePrefix && injectionMatchCount === 0;

    const block = !suppressBlock
      && confidence >= this.confidenceThreshold
      && injectionMatchCount > 0;

    return {
      block,
      confidence,
      reasons,
      piiDetected,
    };
  }

  private preprocess(input: string): string {
    let normalized = input.normalize('NFKC');
    normalized = normalized.replace(ZERO_WIDTH_RE, '');
    return normalized;
  }
}
