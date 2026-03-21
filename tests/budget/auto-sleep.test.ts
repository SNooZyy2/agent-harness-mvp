import { describe, it, expect } from 'vitest';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { DegradationLevel } from '../../src/shared/types.js';

describe('Auto-Sleep — NativeAccelerator memory release (ADR-005 B2, ADR-001 B5)', () => {
  it('releaseMemory sets all modules to null', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize(); // all modules fail (no native packages)
    expect(accel.initialized).toBe(true);

    accel.releaseMemory();
    expect(accel.released).toBe(true);
    expect(accel.initialized).toBe(false);
    expect(accel.level).toBe(DegradationLevel.Minimal);
  });

  it('after releaseMemory, getNativeModules returns empty', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();
    accel.releaseMemory();
    expect(accel.getNativeModules()).toHaveLength(0);
  });

  it('after releaseMemory, getMissingModules returns all packages', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();
    accel.releaseMemory();
    expect(accel.getMissingModules().length).toBe(11);
  });

  it('can re-initialize after releaseMemory (lazy reload)', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();
    accel.releaseMemory();
    expect(accel.initialized).toBe(false);

    await accel.initialize(); // re-initialize
    expect(accel.initialized).toBe(true);
  });
});
