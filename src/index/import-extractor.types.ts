/**
 * Types for import extraction (ADR-006 Part 4).
 */

export interface ImportDef {
  readonly importedName: string;     // 'Database', 'Router', etc.
  readonly sourceModule: string;     // 'better-sqlite3', './types', etc.
  readonly isExternal: boolean;      // true for node_modules
  readonly lineNumber: number;       // 1-based
  readonly isDefault: boolean;       // default import
  readonly isNamespace: boolean;     // import * as X
}

export interface ImportExtractorLike {
  extractImports(filePath: string, content: string): ImportDef[];
}
