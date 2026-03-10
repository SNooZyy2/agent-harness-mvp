/**
 * Types for the tree-sitter symbol parser (ADR-006 Part 2).
 */

export type SymbolKind =
  | 'function' | 'method' | 'class' | 'interface'
  | 'enum' | 'type_alias' | 'const' | 'variable'
  | 'module' | 'struct' | 'impl' | 'trait' | 'static' | 'macro';

export interface SymbolDef {
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: SymbolKind;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly signature: string | null;
  readonly parentName: string | null;
}

export interface SymbolParserLike {
  /** Parse a file and extract symbol definitions */
  parseFile(filePath: string, content: string): SymbolDef[];

  /** Check if a file extension is supported */
  isSupported(filePath: string): boolean;
}
