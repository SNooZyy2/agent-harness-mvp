/**
 * ADR-006 Part 6: Symbol manifest formatter.
 * Formats ranked symbol summaries for a file, within a token budget.
 */

import type { HarnessDb } from '../shared/types.js';

export interface ManifestConfig {
  readonly maxTokens: number;
  readonly maxSymbols: number;
}

export interface ManifestFormatterLike {
  formatManifest(filePath: string, db: HarnessDb): string;
}

interface SymbolRow {
  readonly name: string;
  readonly qualified_name: string;
  readonly kind: string;
  readonly line_start: number;
  readonly line_end: number;
  readonly signature: string | null;
  readonly parent_name: string | null;
}

const DEFAULT_CONFIG: ManifestConfig = {
  maxTokens: 400,
  maxSymbols: 10,
};

const KIND_ABBREV: Record<string, string> = {
  class: 'class',
  interface: 'iface',
  enum: 'enum',
  function: 'fn',
  method: 'fn',
  const: 'const',
  type_alias: 'type',
  variable: 'var',
  struct: 'class',
  module: 'module',
  impl: 'impl',
  trait: 'iface',
  static: 'const',
  macro: 'fn',
};

/** Priority 2 kinds: classes/structs/interfaces rank before functions/methods. */
const STRUCTURAL_KINDS = new Set<string>(['class', 'interface', 'struct', 'trait', 'enum']);

function isExportedHeuristic(name: string): boolean {
  // Heuristic: uppercase first char or ALL_CAPS suggests exported/public
  return /^[A-Z]/.test(name);
}

function kindPriority(kind: string): number {
  // Lower = higher rank
  if (STRUCTURAL_KINDS.has(kind)) return 0;
  return 1;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export class ManifestFormatter implements ManifestFormatterLike {
  private readonly config: ManifestConfig;

  constructor(config?: Partial<ManifestConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  formatManifest(filePath: string, db: HarnessDb): string {
    const rows = db.db.prepare(
      'SELECT name, qualified_name, kind, line_start, line_end, signature, parent_name FROM symbols WHERE file_path = ? ORDER BY line_start'
    ).all(filePath) as SymbolRow[];

    if (rows.length === 0) return '';

    // Build child map for classes/interfaces
    const childMap = new Map<string, string[]>();
    for (const row of rows) {
      if (row.parent_name) {
        const children = childMap.get(row.parent_name) ?? [];
        children.push(row.name);
        childMap.set(row.parent_name, children);
      }
    }

    // Rank and select top symbols
    const ranked = this.rankSymbols(rows);
    const selected = ranked.slice(0, this.config.maxSymbols);

    // Format header
    const header = `[SYM] ${filePath}`;

    // Format each symbol line
    const symbolLines: string[] = [];
    for (const sym of selected) {
      symbolLines.push(this.formatSymbolLine(sym, childMap));
    }

    // Token budget enforcement: remove from bottom until within budget
    while (symbolLines.length > 0) {
      const text = header + '\n' + symbolLines.map(l => '  ' + l).join('\n');
      if (estimateTokens(text) <= this.config.maxTokens) {
        return text;
      }
      // If only 1 symbol left and still over budget, return empty
      if (symbolLines.length === 1) return '';
      symbolLines.pop();
    }

    return '';
  }

  private rankSymbols(rows: SymbolRow[]): SymbolRow[] {
    return [...rows].sort((a, b) => {
      // Priority 1: exported/public first
      const aExported = isExportedHeuristic(a.name) ? 0 : 1;
      const bExported = isExportedHeuristic(b.name) ? 0 : 1;
      if (aExported !== bExported) return aExported - bExported;

      // Priority 2: structural kinds (class/interface/enum) before functions
      const aKind = kindPriority(a.kind);
      const bKind = kindPriority(b.kind);
      if (aKind !== bKind) return aKind - bKind;

      // Priority 3: larger span ranked higher
      const aSpan = a.line_end - a.line_start;
      const bSpan = b.line_end - b.line_start;
      if (aSpan !== bSpan) return bSpan - aSpan;

      // Tiebreaker: alphabetical by name
      return a.name.localeCompare(b.name);
    });
  }

  private formatSymbolLine(sym: SymbolRow, childMap: Map<string, string[]>): string {
    const abbrev = KIND_ABBREV[sym.kind] ?? sym.kind;
    const lineRange = sym.line_start === sym.line_end
      ? `[L${sym.line_start}]`
      : `[L${sym.line_start}-L${sym.line_end}]`;

    // For classes/interfaces, show child names in braces
    const children = childMap.get(sym.name);
    if (STRUCTURAL_KINDS.has(sym.kind) && children && children.length > 0) {
      return `${abbrev} ${sym.name} { ${children.join(', ')} }  ${lineRange}`;
    }

    // For callable symbols with signatures
    if (sym.signature) {
      return `${abbrev} ${sym.name}${sym.signature}  ${lineRange}`;
    }

    return `${abbrev} ${sym.name}  ${lineRange}`;
  }
}
