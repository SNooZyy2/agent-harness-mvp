import { describe, it, expect } from 'vitest';
import { SymbolParser } from '../../src/index/symbol-parser.js';
import type { SymbolDef } from '../../src/index/symbol-parser.types.js';

describe('SymbolParser', () => {
  const parser = new SymbolParser();

  describe('isSupported', () => {
    it('supports .ts files', () => {
      expect(parser.isSupported('foo.ts')).toBe(true);
    });

    it('supports .tsx files', () => {
      expect(parser.isSupported('component.tsx')).toBe(true);
    });

    it('supports .js files', () => {
      expect(parser.isSupported('module.js')).toBe(true);
    });

    it('supports .jsx files', () => {
      expect(parser.isSupported('component.jsx')).toBe(true);
    });

    it('rejects unsupported extensions', () => {
      expect(parser.isSupported('file.py')).toBe(false);
      expect(parser.isSupported('file.rs')).toBe(false);
      expect(parser.isSupported('file.css')).toBe(false);
      expect(parser.isSupported('file')).toBe(false);
    });
  });

  describe('parseFile — unsupported files', () => {
    it('returns empty array for unsupported file extensions', () => {
      const result = parser.parseFile('foo.py', 'def hello(): pass');
      expect(result).toEqual([]);
    });
  });

  describe('parseFile — function declarations', () => {
    it('extracts a simple function declaration', () => {
      const code = `function greet(name: string): void {
  console.log(name);
}`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'greet',
        qualifiedName: 'greet',
        kind: 'function',
        lineStart: 1,
        lineEnd: 3,
        parentName: null,
      }));
    });

    it('extracts function signature with parameters and return type', () => {
      const code = `function add(a: number, b: number): number {
  return a + b;
}`;
      const symbols = parser.parseFile('test.ts', code);
      const fn = symbols.find(s => s.name === 'add');
      expect(fn).toBeDefined();
      expect(fn!.signature).toContain('a: number');
      expect(fn!.signature).toContain('b: number');
      expect(fn!.signature).toContain('number');
    });
  });

  describe('parseFile — class declarations', () => {
    it('extracts a class declaration', () => {
      const code = `class MyClass {
  value: number;
}`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'MyClass',
        qualifiedName: 'MyClass',
        kind: 'class',
        lineStart: 1,
        lineEnd: 3,
        parentName: null,
      }));
    });

    it('extracts methods with qualified names', () => {
      const code = `class Calculator {
  add(a: number, b: number): number {
    return a + b;
  }
  subtract(a: number, b: number): number {
    return a - b;
  }
}`;
      const symbols = parser.parseFile('test.ts', code);
      const addMethod = symbols.find(s => s.name === 'add' && s.kind === 'method');
      expect(addMethod).toBeDefined();
      expect(addMethod!.qualifiedName).toBe('Calculator.add');
      expect(addMethod!.parentName).toBe('Calculator');
      expect(addMethod!.lineStart).toBe(2);
      expect(addMethod!.lineEnd).toBe(4);

      const subMethod = symbols.find(s => s.name === 'subtract' && s.kind === 'method');
      expect(subMethod).toBeDefined();
      expect(subMethod!.qualifiedName).toBe('Calculator.subtract');
      expect(subMethod!.parentName).toBe('Calculator');
    });
  });

  describe('parseFile — interface declarations', () => {
    it('extracts an interface declaration', () => {
      const code = `interface Logger {
  log(message: string): void;
  error(message: string): void;
}`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'Logger',
        qualifiedName: 'Logger',
        kind: 'interface',
        lineStart: 1,
        lineEnd: 4,
        parentName: null,
      }));
    });
  });

  describe('parseFile — enum declarations', () => {
    it('extracts an enum declaration', () => {
      const code = `enum Color {
  Red,
  Green,
  Blue
}`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'Color',
        qualifiedName: 'Color',
        kind: 'enum',
        lineStart: 1,
        lineEnd: 5,
        parentName: null,
      }));
    });
  });

  describe('parseFile — type aliases', () => {
    it('extracts a type alias', () => {
      const code = `type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'Result',
        qualifiedName: 'Result',
        kind: 'type_alias',
        lineStart: 1,
        lineEnd: 1,
        parentName: null,
      }));
    });
  });

  describe('parseFile — const declarations', () => {
    it('extracts a const declaration', () => {
      const code = `const MAX_RETRIES = 3;`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'MAX_RETRIES',
        qualifiedName: 'MAX_RETRIES',
        kind: 'const',
        lineStart: 1,
        lineEnd: 1,
        parentName: null,
      }));
    });

    it('extracts const arrow function with signature', () => {
      const code = `const multiply = (a: number, b: number): number => {
  return a * b;
};`;
      const symbols = parser.parseFile('test.ts', code);
      const fn = symbols.find(s => s.name === 'multiply');
      expect(fn).toBeDefined();
      expect(fn!.kind).toBe('const');
      expect(fn!.lineStart).toBe(1);
      expect(fn!.lineEnd).toBe(3);
    });
  });

  describe('parseFile — variable declarations', () => {
    it('extracts a let/var declaration', () => {
      const code = `let counter = 0;
var name = "test";`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'counter',
        qualifiedName: 'counter',
        kind: 'variable',
        lineStart: 1,
        lineEnd: 1,
      }));
      expect(symbols).toContainEqual(expect.objectContaining({
        name: 'name',
        qualifiedName: 'name',
        kind: 'variable',
        lineStart: 2,
        lineEnd: 2,
      }));
    });
  });

  describe('parseFile — exported symbols', () => {
    it('extracts symbols from export statements', () => {
      const code = `export function publicFn(): void {}
export class PublicClass {}
export interface PublicInterface {}
export const PUBLIC_CONST = 42;`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols.find(s => s.name === 'publicFn')).toBeDefined();
      expect(symbols.find(s => s.name === 'PublicClass')).toBeDefined();
      expect(symbols.find(s => s.name === 'PublicInterface')).toBeDefined();
      expect(symbols.find(s => s.name === 'PUBLIC_CONST')).toBeDefined();
    });

    it('extracts symbols from export default', () => {
      const code = `export default class MainClass {
  run(): void {}
}`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols.find(s => s.name === 'MainClass')).toBeDefined();
    });
  });

  describe('parseFile — nested class methods', () => {
    it('handles multiple methods in a class with correct qualified names', () => {
      const code = `class Service {
  constructor(private db: Database) {}

  async start(): Promise<void> {
    await this.db.connect();
  }

  stop(): void {
    this.db.disconnect();
  }

  private validate(input: string): boolean {
    return input.length > 0;
  }
}`;
      const symbols = parser.parseFile('test.ts', code);

      const classSymbol = symbols.find(s => s.name === 'Service' && s.kind === 'class');
      expect(classSymbol).toBeDefined();

      const constructor = symbols.find(s => s.name === 'constructor' && s.kind === 'method');
      expect(constructor).toBeDefined();
      expect(constructor!.qualifiedName).toBe('Service.constructor');
      expect(constructor!.parentName).toBe('Service');

      const start = symbols.find(s => s.name === 'start' && s.kind === 'method');
      expect(start).toBeDefined();
      expect(start!.qualifiedName).toBe('Service.start');

      const stop = symbols.find(s => s.name === 'stop' && s.kind === 'method');
      expect(stop).toBeDefined();
      expect(stop!.qualifiedName).toBe('Service.stop');

      const validate = symbols.find(s => s.name === 'validate' && s.kind === 'method');
      expect(validate).toBeDefined();
      expect(validate!.qualifiedName).toBe('Service.validate');
    });
  });

  describe('parseFile — function signatures', () => {
    it('captures full function signature with params and return type', () => {
      const code = `function processData(input: string[], options: { verbose: boolean }): Result<Data> {
  return { ok: true, value: {} };
}`;
      const symbols = parser.parseFile('test.ts', code);
      const fn = symbols.find(s => s.name === 'processData');
      expect(fn).toBeDefined();
      expect(fn!.signature).toBeTruthy();
      expect(fn!.signature).toContain('input: string[]');
      expect(fn!.signature).toContain('verbose: boolean');
    });

    it('captures method signature', () => {
      const code = `class Foo {
  bar(x: number, y: string): boolean {
    return true;
  }
}`;
      const symbols = parser.parseFile('test.ts', code);
      const method = symbols.find(s => s.name === 'bar' && s.kind === 'method');
      expect(method).toBeDefined();
      expect(method!.signature).toBeTruthy();
      expect(method!.signature).toContain('x: number');
      expect(method!.signature).toContain('y: string');
    });
  });

  describe('parseFile — parse errors produce partial results', () => {
    it('returns whatever symbols were successfully parsed from broken code', () => {
      const code = `function validFn(): void {}

class BrokenClass {
  // syntax error below
  method( {
    )))
  }
}

function anotherValid(): string { return "ok"; }`;
      const symbols = parser.parseFile('test.ts', code);
      // Should get at least the valid function(s)
      const validFn = symbols.find(s => s.name === 'validFn');
      expect(validFn).toBeDefined();
    });
  });

  describe('parseFile — JSX support', () => {
    it('parses .tsx files', () => {
      const code = `interface Props {
  name: string;
}

function Greeting({ name }: Props): JSX.Element {
  return <div>Hello {name}</div>;
}`;
      const symbols = parser.parseFile('component.tsx', code);
      expect(symbols.find(s => s.name === 'Props' && s.kind === 'interface')).toBeDefined();
      expect(symbols.find(s => s.name === 'Greeting' && s.kind === 'function')).toBeDefined();
    });

    it('parses .jsx files', () => {
      const code = `function Button({ label }) {
  return <button>{label}</button>;
}`;
      // JSX files use TSX grammar since tree-sitter-typescript handles JSX
      const symbols = parser.parseFile('button.jsx', code);
      expect(symbols.find(s => s.name === 'Button' && s.kind === 'function')).toBeDefined();
    });
  });

  describe('parseFile — JavaScript files', () => {
    it('parses .js files', () => {
      const code = `function hello() {
  console.log("hello");
}

class JsClass {
  method() {
    return 42;
  }
}`;
      const symbols = parser.parseFile('module.js', code);
      expect(symbols.find(s => s.name === 'hello' && s.kind === 'function')).toBeDefined();
      expect(symbols.find(s => s.name === 'JsClass' && s.kind === 'class')).toBeDefined();
      expect(symbols.find(s => s.name === 'method' && s.kind === 'method')).toBeDefined();
    });
  });

  describe('parseFile — signature is null for non-callable symbols', () => {
    it('signature is null for class, interface, enum, type alias, const (non-function)', () => {
      const code = `class Foo {}
interface Bar {}
enum Baz { A }
type Qux = string;
const VAL = 42;`;
      const symbols = parser.parseFile('test.ts', code);
      expect(symbols.find(s => s.name === 'Foo')!.signature).toBeNull();
      expect(symbols.find(s => s.name === 'Bar')!.signature).toBeNull();
      expect(symbols.find(s => s.name === 'Baz')!.signature).toBeNull();
      expect(symbols.find(s => s.name === 'Qux')!.signature).toBeNull();
      expect(symbols.find(s => s.name === 'VAL')!.signature).toBeNull();
    });
  });
});
