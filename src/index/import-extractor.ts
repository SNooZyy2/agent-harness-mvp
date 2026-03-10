/**
 * ADR-006 Part 4: Import extraction using tree-sitter.
 *
 * Extracts import statements from TypeScript/JavaScript files and
 * classifies them as internal (relative) or external (node_modules).
 */

// tree-sitter is a native addon without TypeScript declarations — `any` is unavoidable here
import Parser from 'tree-sitter';
import TsGrammars from 'tree-sitter-typescript';

import type { ImportDef, ImportExtractorLike } from './import-extractor.types.js';

const { typescript: TypeScriptGrammar, tsx: TsxGrammar } = TsGrammars;

const SUPPORTED_EXTENSIONS: ReadonlyMap<string, 'ts' | 'tsx'> = new Map([
  ['.ts', 'ts'],
  ['.js', 'ts'],
  ['.tsx', 'tsx'],
  ['.jsx', 'tsx'],
]);

function getExtension(filePath: string): string {
  const dotIndex = filePath.lastIndexOf('.');
  if (dotIndex === -1) return '';
  return filePath.slice(dotIndex).toLowerCase();
}

function isExternalModule(sourceModule: string): boolean {
  return !sourceModule.startsWith('.') && !sourceModule.startsWith('..');
}

/**
 * Strips surrounding quotes (single, double, or backtick) from a string literal.
 */
function stripQuotes(raw: string): string {
  if (raw.length >= 2) {
    const first = raw[0];
    if ((first === '"' || first === "'" || first === '`') && raw[raw.length - 1] === first) {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

export class ImportExtractor implements ImportExtractorLike {
  private readonly tsParser: Parser;
  private readonly tsxParser: Parser;

  constructor() {
    this.tsParser = new Parser();
    // tree-sitter's setLanguage is typed as `(language?: any) => void` — no Language type exists
    this.tsParser.setLanguage(TypeScriptGrammar);

    this.tsxParser = new Parser();
    this.tsxParser.setLanguage(TsxGrammar);
  }

  extractImports(filePath: string, content: string): ImportDef[] {
    const grammarType = SUPPORTED_EXTENSIONS.get(getExtension(filePath));
    if (!grammarType) return [];

    const parser = grammarType === 'tsx' ? this.tsxParser : this.tsParser;

    let tree: Parser.Tree;
    try {
      tree = parser.parse(content);
    } catch {
      return [];
    }

    const imports: ImportDef[] = [];
    this.visitRoot(tree.rootNode, imports);
    return imports;
  }

  private visitRoot(root: Parser.SyntaxNode, imports: ImportDef[]): void {
    for (let i = 0; i < root.namedChildCount; i++) {
      const node = root.namedChild(i);
      if (!node) continue;

      if (node.type === 'import_statement') {
        this.extractImportStatement(node, imports);
      } else if (node.type === 'export_statement') {
        this.extractReExport(node, imports);
      }
    }
  }

  private extractImportStatement(node: Parser.SyntaxNode, imports: ImportDef[]): void {
    const sourceNode = node.namedChildren.find(c => c.type === 'string');
    if (!sourceNode) return;

    const sourceModule = stripQuotes(sourceNode.text);
    const external = isExternalModule(sourceModule);
    const lineNumber = node.startPosition.row + 1;

    // Find the import clause — could be default, named, namespace, or combo
    const importClause = node.namedChildren.find(c => c.type === 'import_clause');
    if (!importClause) {
      // Side-effect import: `import './foo'` — no bindings, skip
      return;
    }

    for (let i = 0; i < importClause.namedChildCount; i++) {
      const child = importClause.namedChild(i);
      if (!child) continue;

      if (child.type === 'identifier') {
        // Default import: `import X from '...'`
        imports.push({
          importedName: child.text,
          sourceModule,
          isExternal: external,
          lineNumber,
          isDefault: true,
          isNamespace: false,
        });
      } else if (child.type === 'namespace_import') {
        // `import * as X from '...'`
        const nameNode = child.namedChildren.find(c => c.type === 'identifier');
        if (nameNode) {
          imports.push({
            importedName: nameNode.text,
            sourceModule,
            isExternal: external,
            lineNumber,
            isDefault: false,
            isNamespace: true,
          });
        }
      } else if (child.type === 'named_imports') {
        this.extractNamedSpecifiers(child, sourceModule, external, lineNumber, imports);
      }
    }
  }

  private extractReExport(node: Parser.SyntaxNode, imports: ImportDef[]): void {
    // `export { X, Y } from './foo'` — has both export_clause and string source
    const sourceNode = node.namedChildren.find(c => c.type === 'string');
    if (!sourceNode) return; // Not a re-export, just a regular export

    const sourceModule = stripQuotes(sourceNode.text);
    const external = isExternalModule(sourceModule);
    const lineNumber = node.startPosition.row + 1;

    const exportClause = node.namedChildren.find(c => c.type === 'export_clause');
    if (!exportClause) return;

    this.extractNamedSpecifiers(exportClause, sourceModule, external, lineNumber, imports);
  }

  private extractNamedSpecifiers(
    node: Parser.SyntaxNode,
    sourceModule: string,
    external: boolean,
    lineNumber: number,
    imports: ImportDef[],
  ): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const specifier = node.namedChild(i);
      if (!specifier) continue;

      if (specifier.type === 'import_specifier' || specifier.type === 'export_specifier') {
        const nameNode = specifier.namedChildren.find(c => c.type === 'identifier');
        if (nameNode) {
          imports.push({
            importedName: nameNode.text,
            sourceModule,
            isExternal: external,
            lineNumber,
            isDefault: false,
            isNamespace: false,
          });
        }
      }
    }
  }
}
