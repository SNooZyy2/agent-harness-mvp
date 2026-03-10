import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ManifestFormatter } from '../../src/index/manifest-formatter.js';
import { openHarnessDb, type HarnessDb } from '../../src/shared/db.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-test-'));
}

function insertSymbol(
  db: HarnessDb,
  filePath: string,
  name: string,
  kind: string,
  lineStart: number,
  lineEnd: number,
  signature: string | null = null,
  parentName: string | null = null,
  qualifiedName?: string,
): void {
  db.db.prepare(
    'INSERT INTO symbols (file_path, name, qualified_name, kind, line_start, line_end, signature, parent_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(filePath, name, qualifiedName ?? name, kind, lineStart, lineEnd, signature, parentName);
}

describe('ManifestFormatter', () => {
  let dir: string;
  let harnessDb: HarnessDb;
  let formatter: ManifestFormatter;

  beforeEach(() => {
    dir = tmpDir();
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
    formatter = new ManifestFormatter();
  });

  afterEach(() => {
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('ranking — classes/interfaces before functions', () => {
    it('ranks classes and interfaces before functions in output', () => {
      const file = 'src/example.ts';
      insertSymbol(harnessDb, file, 'myFunction', 'function', 10, 20, '(x: number): void');
      insertSymbol(harnessDb, file, 'MyClass', 'class', 1, 50);
      insertSymbol(harnessDb, file, 'MyInterface', 'interface', 52, 60);

      const result = formatter.formatManifest(file, harnessDb);
      const lines = result.split('\n').filter(l => l.trim());
      // Header first, then class/interface, then function
      expect(lines[0]).toBe('[SYM] src/example.ts');
      // Classes/interfaces should appear before functions
      const classIdx = lines.findIndex(l => l.includes('class MyClass'));
      const ifaceIdx = lines.findIndex(l => l.includes('iface MyInterface'));
      const fnIdx = lines.findIndex(l => l.includes('fn myFunction'));
      expect(classIdx).toBeLessThan(fnIdx);
      expect(ifaceIdx).toBeLessThan(fnIdx);
    });
  });

  describe('ranking — larger spans before smaller', () => {
    it('ranks symbols with more lines higher within same priority', () => {
      const file = 'src/span.ts';
      insertSymbol(harnessDb, file, 'smallFn', 'function', 1, 5, '(): void');
      insertSymbol(harnessDb, file, 'bigFn', 'function', 10, 100, '(): void');

      const result = formatter.formatManifest(file, harnessDb);
      const lines = result.split('\n').filter(l => l.trim());
      const bigIdx = lines.findIndex(l => l.includes('bigFn'));
      const smallIdx = lines.findIndex(l => l.includes('smallFn'));
      expect(bigIdx).toBeLessThan(smallIdx);
    });
  });

  describe('format matches ADR-006 spec', () => {
    it('produces correct header and symbol lines', () => {
      const file = 'src/learning/trajectory.ts';
      insertSymbol(harnessDb, file, 'TrajectoryRecorder', 'class', 10, 110);
      insertSymbol(harnessDb, file, 'record', 'method', 42, 87, '(event: TrajectoryEvent): void', 'TrajectoryRecorder', 'TrajectoryRecorder.record');
      insertSymbol(harnessDb, file, 'getStats', 'method', 89, 110, '(): TrajectoryStats', 'TrajectoryRecorder', 'TrajectoryRecorder.getStats');
      insertSymbol(harnessDb, file, 'DEFAULT_BATCH_SIZE', 'const', 12, 12);

      const result = formatter.formatManifest(file, harnessDb);
      const lines = result.split('\n').filter(l => l.trim());

      expect(lines[0]).toBe('[SYM] src/learning/trajectory.ts');
      // Class should include child methods as fields
      expect(lines[1]).toContain('class TrajectoryRecorder');
      expect(lines[1]).toContain('record');
      expect(lines[1]).toContain('getStats');
      // Method lines with signature and line range
      expect(lines).toContainEqual(expect.stringContaining('fn record(event: TrajectoryEvent): void'));
      expect(lines).toContainEqual(expect.stringContaining('[L42-L87]'));
      expect(lines).toContainEqual(expect.stringContaining('fn getStats(): TrajectoryStats'));
      expect(lines).toContainEqual(expect.stringContaining('[L89-L110]'));
      // Const line
      expect(lines).toContainEqual(expect.stringContaining('const DEFAULT_BATCH_SIZE'));
      expect(lines).toContainEqual(expect.stringContaining('[L12]'));
    });

    it('uses correct kind abbreviations', () => {
      const file = 'src/kinds.ts';
      insertSymbol(harnessDb, file, 'MyClass', 'class', 1, 10);
      insertSymbol(harnessDb, file, 'MyIface', 'interface', 12, 20);
      insertSymbol(harnessDb, file, 'MyEnum', 'enum', 22, 30);
      insertSymbol(harnessDb, file, 'myFn', 'function', 32, 40, '(): void');
      insertSymbol(harnessDb, file, 'myMethod', 'method', 42, 50, '(): void', 'MyClass', 'MyClass.myMethod');
      insertSymbol(harnessDb, file, 'MY_CONST', 'const', 52, 52);
      insertSymbol(harnessDb, file, 'MyType', 'type_alias', 54, 54);
      insertSymbol(harnessDb, file, 'myVar', 'variable', 56, 56);

      const result = formatter.formatManifest(file, harnessDb);
      expect(result).toContain('class MyClass');
      expect(result).toContain('iface MyIface');
      expect(result).toContain('enum MyEnum');
      expect(result).toContain('fn myFn');
      expect(result).toContain('fn myMethod');
      expect(result).toContain('const MY_CONST');
      expect(result).toContain('type MyType');
      expect(result).toContain('var myVar');
    });
  });

  describe('token budget enforcement', () => {
    it('truncates symbols from bottom when exceeding maxTokens', () => {
      const file = 'src/big.ts';
      // Insert many symbols to exceed default budget
      for (let i = 0; i < 20; i++) {
        insertSymbol(harnessDb, file, `function${i}`, 'function', i * 10 + 1, i * 10 + 5, `(arg${i}: string): void`);
      }

      const smallFormatter = new ManifestFormatter({ maxTokens: 100, maxSymbols: 10 });
      const result = smallFormatter.formatManifest(file, harnessDb);

      // Should have header + fewer symbols than total
      const lines = result.split('\n').filter(l => l.trim());
      expect(lines.length).toBeGreaterThan(1); // at least header + 1 symbol
      expect(lines.length).toBeLessThan(22); // fewer than all 20 + header

      // Token estimate should be within budget
      const tokenEstimate = Math.ceil(result.length / 4);
      expect(tokenEstimate).toBeLessThanOrEqual(100);
    });

    it('returns empty string when even 1 symbol exceeds budget', () => {
      const file = 'src/huge.ts';
      insertSymbol(harnessDb, file, 'VeryLongFunctionNameThatExceedsTheTokenBudget', 'function', 1, 100,
        '(reallyLongParam: VeryLongTypeName, anotherLongParam: AnotherVeryLongTypeName): SuperLongReturnType');

      const tinyFormatter = new ManifestFormatter({ maxTokens: 5, maxSymbols: 10 });
      const result = tinyFormatter.formatManifest(file, harnessDb);
      expect(result).toBe('');
    });
  });

  describe('empty manifest for file with no symbols', () => {
    it('returns empty string when no symbols found for file', () => {
      const result = formatter.formatManifest('src/nonexistent.ts', harnessDb);
      expect(result).toBe('');
    });
  });

  describe('single-line symbol format', () => {
    it('uses [L<line>] for single-line symbols', () => {
      const file = 'src/single.ts';
      insertSymbol(harnessDb, file, 'CONSTANT', 'const', 5, 5);

      const result = formatter.formatManifest(file, harnessDb);
      expect(result).toContain('[L5]');
      expect(result).not.toContain('[L5-L5]');
    });
  });

  describe('maxSymbols limit', () => {
    it('limits output to maxSymbols symbols', () => {
      const file = 'src/many.ts';
      for (let i = 0; i < 15; i++) {
        insertSymbol(harnessDb, file, `fn${String(i).padStart(2, '0')}`, 'function', i * 10 + 1, i * 10 + 5);
      }

      const limited = new ManifestFormatter({ maxTokens: 2000, maxSymbols: 5 });
      const result = limited.formatManifest(file, harnessDb);
      const symbolLines = result.split('\n').filter(l => l.startsWith('  '));
      expect(symbolLines.length).toBeLessThanOrEqual(5);
    });
  });

  describe('alphabetical ordering within same priority', () => {
    it('sorts alphabetically among same kind and span size', () => {
      const file = 'src/alpha.ts';
      insertSymbol(harnessDb, file, 'charlie', 'function', 1, 5);
      insertSymbol(harnessDb, file, 'alpha', 'function', 10, 14);
      insertSymbol(harnessDb, file, 'bravo', 'function', 20, 24);

      const result = formatter.formatManifest(file, harnessDb);
      const lines = result.split('\n').filter(l => l.trim().startsWith('fn'));
      // Same span size, so alphabetical
      expect(lines[0]).toContain('alpha');
      expect(lines[1]).toContain('bravo');
      expect(lines[2]).toContain('charlie');
    });
  });

  describe('class with child symbols', () => {
    it('shows child method names in class summary line', () => {
      const file = 'src/cls.ts';
      insertSymbol(harnessDb, file, 'MyService', 'class', 1, 50);
      insertSymbol(harnessDb, file, 'start', 'method', 5, 20, '(): Promise<void>', 'MyService', 'MyService.start');
      insertSymbol(harnessDb, file, 'stop', 'method', 22, 40, '(): void', 'MyService', 'MyService.stop');

      const result = formatter.formatManifest(file, harnessDb);
      const classLine = result.split('\n').find(l => l.includes('class MyService'));
      expect(classLine).toBeDefined();
      expect(classLine).toContain('start');
      expect(classLine).toContain('stop');
    });
  });
});
