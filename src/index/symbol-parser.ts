/**
 * ADR-006 Part 2: Tree-sitter symbol parser for TypeScript/JavaScript files.
 *
 * Extracts symbol definitions (functions, classes, methods, interfaces, etc.)
 * from source code using tree-sitter parsing.
 *
 * Scoping note: ADR-006 D2 specifies indexing "12 packages across 4 repos"
 * including Rust and Python. Phase 2 scopes to TS/JS only because the harness
 * indexes its own codebase (which is TypeScript), not the ruvnet research repos.
 * See docs/adrs-final/ADR-006-AMENDMENTS.md for the full scoping rationale.
 */

// tree-sitter is a native addon without TypeScript declarations — `any` is unavoidable here
// eslint-disable-next-line @typescript-eslint/no-var-requires
import Parser from 'tree-sitter';
// eslint-disable-next-line @typescript-eslint/no-var-requires
import TsGrammars from 'tree-sitter-typescript';

import type { SymbolDef, SymbolKind, SymbolParserLike } from './symbol-parser.types.js';

const { typescript: TypeScriptGrammar, tsx: TsxGrammar } = TsGrammars;

const SUPPORTED_EXTENSIONS: ReadonlyMap<string, 'ts' | 'tsx'> = new Map([
  ['.ts', 'ts'],
  ['.js', 'ts'],    // JS is a subset of TS grammar
  ['.tsx', 'tsx'],
  ['.jsx', 'tsx'],  // JSX uses TSX grammar
]);

/** Extract file extension including the dot. */
function getExtension(filePath: string): string {
  const dotIndex = filePath.lastIndexOf('.');
  if (dotIndex === -1) return '';
  return filePath.slice(dotIndex).toLowerCase();
}

/**
 * Tree-sitter based symbol parser. Extracts function, class, method,
 * interface, enum, type alias, const, and variable declarations from
 * TypeScript and JavaScript source files.
 */
export class SymbolParser implements SymbolParserLike {
  private readonly tsParser: Parser;
  private readonly tsxParser: Parser;

  constructor() {
    this.tsParser = new Parser();
    // tree-sitter's setLanguage is typed as `(language?: any) => void` — no Language type exists
    this.tsParser.setLanguage(TypeScriptGrammar);

    this.tsxParser = new Parser();
    this.tsxParser.setLanguage(TsxGrammar);
  }

  isSupported(filePath: string): boolean {
    return SUPPORTED_EXTENSIONS.has(getExtension(filePath));
  }

  parseFile(filePath: string, content: string): SymbolDef[] {
    const grammarType = SUPPORTED_EXTENSIONS.get(getExtension(filePath));
    if (!grammarType) return [];

    const parser = grammarType === 'tsx' ? this.tsxParser : this.tsParser;

    let tree: Parser.Tree;
    try {
      tree = parser.parse(content);
    } catch {
      // Total parse failure — return empty
      return [];
    }

    const symbols: SymbolDef[] = [];
    this.visitNode(tree.rootNode, null, symbols);
    return symbols;
  }

  /**
   * Recursively visit AST nodes and extract symbol definitions.
   * parentClassName is set when inside a class_declaration body.
   */
  private visitNode(
    node: Parser.SyntaxNode,
    parentClassName: string | null,
    symbols: SymbolDef[],
  ): void {
    switch (node.type) {
      case 'function_declaration':
        this.extractFunction(node, symbols);
        break;

      case 'class_declaration':
        this.extractClass(node, symbols);
        break;

      case 'interface_declaration':
        this.extractInterface(node, symbols);
        break;

      case 'enum_declaration':
        this.extractEnum(node, symbols);
        break;

      case 'type_alias_declaration':
        this.extractTypeAlias(node, symbols);
        break;

      case 'lexical_declaration':
        this.extractLexicalDeclaration(node, parentClassName, symbols);
        break;

      case 'variable_declaration':
        this.extractVariableDeclaration(node, symbols);
        break;

      case 'method_definition':
        if (parentClassName) {
          this.extractMethod(node, parentClassName, symbols);
        }
        break;

      case 'export_statement': {
        // Unwrap export: visit children to find the actual declaration
        for (let i = 0; i < node.namedChildCount; i++) {
          const child = node.namedChild(i);
          if (child) {
            this.visitNode(child, parentClassName, symbols);
          }
        }
        return; // Don't recurse further — already visited children
      }

      default:
        break;
    }

    // Recurse into children (except for nodes we already handled)
    if (node.type !== 'export_statement') {
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child) {
          // Pass className context when entering a class body
          if (node.type === 'class_declaration' || node.type === 'abstract_class_declaration') {
            const className = this.getIdentifierName(node);
            this.visitNode(child, className, symbols);
          } else {
            this.visitNode(child, parentClassName, symbols);
          }
        }
      }
    }
  }

  private extractFunction(node: Parser.SyntaxNode, symbols: SymbolDef[]): void {
    const name = this.getIdentifierName(node);
    if (!name) return;

    symbols.push({
      name,
      qualifiedName: name,
      kind: 'function',
      lineStart: node.startPosition.row + 1,
      lineEnd: node.endPosition.row + 1,
      signature: this.extractSignature(node),
      parentName: null,
    });
  }

  private extractClass(node: Parser.SyntaxNode, symbols: SymbolDef[]): void {
    const name = this.getClassOrTypeName(node);
    if (!name) return;

    symbols.push({
      name,
      qualifiedName: name,
      kind: 'class',
      lineStart: node.startPosition.row + 1,
      lineEnd: node.endPosition.row + 1,
      signature: null,
      parentName: null,
    });
    // Children (methods) are visited by the recursive traversal
  }

  private extractInterface(node: Parser.SyntaxNode, symbols: SymbolDef[]): void {
    const name = this.getClassOrTypeName(node);
    if (!name) return;

    symbols.push({
      name,
      qualifiedName: name,
      kind: 'interface',
      lineStart: node.startPosition.row + 1,
      lineEnd: node.endPosition.row + 1,
      signature: null,
      parentName: null,
    });
  }

  private extractEnum(node: Parser.SyntaxNode, symbols: SymbolDef[]): void {
    const name = this.getIdentifierName(node);
    if (!name) return;

    symbols.push({
      name,
      qualifiedName: name,
      kind: 'enum',
      lineStart: node.startPosition.row + 1,
      lineEnd: node.endPosition.row + 1,
      signature: null,
      parentName: null,
    });
  }

  private extractTypeAlias(node: Parser.SyntaxNode, symbols: SymbolDef[]): void {
    const name = this.getClassOrTypeName(node);
    if (!name) return;

    symbols.push({
      name,
      qualifiedName: name,
      kind: 'type_alias',
      lineStart: node.startPosition.row + 1,
      lineEnd: node.endPosition.row + 1,
      signature: null,
      parentName: null,
    });
  }

  private extractLexicalDeclaration(
    node: Parser.SyntaxNode,
    parentClassName: string | null,
    symbols: SymbolDef[],
  ): void {
    const keyword = node.firstChild?.type; // 'const' or 'let'
    const kind: SymbolKind = keyword === 'const' ? 'const' : 'variable';

    for (let i = 0; i < node.namedChildCount; i++) {
      const declarator = node.namedChild(i);
      if (declarator?.type !== 'variable_declarator') continue;

      const nameNode = declarator.namedChildren.find(
        c => c.type === 'identifier',
      );
      if (!nameNode) continue;

      const name = nameNode.text;

      // Check if the value is an arrow function — extract its signature
      const valueNode = declarator.namedChildren.find(
        c => c.type === 'arrow_function' || c.type === 'function_expression',
      );
      const signature = valueNode ? this.extractSignature(valueNode) : null;

      symbols.push({
        name,
        qualifiedName: parentClassName ? `${parentClassName}.${name}` : name,
        kind,
        lineStart: node.startPosition.row + 1,
        lineEnd: node.endPosition.row + 1,
        signature,
        parentName: parentClassName,
      });
    }
  }

  private extractVariableDeclaration(
    node: Parser.SyntaxNode,
    symbols: SymbolDef[],
  ): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const declarator = node.namedChild(i);
      if (declarator?.type !== 'variable_declarator') continue;

      const nameNode = declarator.namedChildren.find(
        c => c.type === 'identifier',
      );
      if (!nameNode) continue;

      symbols.push({
        name: nameNode.text,
        qualifiedName: nameNode.text,
        kind: 'variable',
        lineStart: node.startPosition.row + 1,
        lineEnd: node.endPosition.row + 1,
        signature: null,
        parentName: null,
      });
    }
  }

  private extractMethod(
    node: Parser.SyntaxNode,
    className: string,
    symbols: SymbolDef[],
  ): void {
    const nameNode = node.namedChildren.find(
      c => c.type === 'property_identifier' || c.type === 'identifier',
    );
    // constructor has no property_identifier — its name is the keyword "constructor"
    const name = nameNode?.text ?? (node.firstChild?.text === 'constructor' ? 'constructor' : null);
    if (!name) return;

    symbols.push({
      name,
      qualifiedName: `${className}.${name}`,
      kind: 'method',
      lineStart: node.startPosition.row + 1,
      lineEnd: node.endPosition.row + 1,
      signature: this.extractSignature(node),
      parentName: className,
    });
  }

  /**
   * Extract a function/method signature: "(params): returnType"
   */
  private extractSignature(node: Parser.SyntaxNode): string | null {
    const params = node.namedChildren.find(c => c.type === 'formal_parameters');
    if (!params) return null;

    const returnType = node.namedChildren.find(c => c.type === 'type_annotation');
    if (returnType) {
      return `${params.text}${returnType.text}`;
    }
    return params.text;
  }

  /**
   * Get the identifier name from a function/enum declaration node.
   * These use 'identifier' child nodes.
   */
  private getIdentifierName(node: Parser.SyntaxNode): string | null {
    const nameNode = node.namedChildren.find(
      c => c.type === 'identifier' || c.type === 'type_identifier',
    );
    return nameNode?.text ?? null;
  }

  /**
   * Get the type_identifier name from class/interface/type_alias nodes.
   * These use 'type_identifier' child nodes.
   */
  private getClassOrTypeName(node: Parser.SyntaxNode): string | null {
    const nameNode = node.namedChildren.find(
      c => c.type === 'type_identifier' || c.type === 'identifier',
    );
    return nameNode?.text ?? null;
  }
}
