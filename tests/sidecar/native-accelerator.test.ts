import { describe, it, expect } from 'vitest';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { DegradationLevel } from '../../src/shared/types.js';

describe('NativeAccelerator', () => {
  it('initializes and detects available @ruvector packages', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    expect(accel.initialized).toBe(true);
    expect(accel.level).toBeGreaterThanOrEqual(DegradationLevel.Minimal);

    const caps = accel.getCapabilities();
    expect(caps.length).toBe(11);

    const available = caps.filter(c => c.available);
    const missing = caps.filter(c => !c.available);
    expect(available.length + missing.length).toBe(11);
  });

  it('detects router package', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    const routerMod = accel.getNativeModule('router');
    if (routerMod) {
      expect(accel.getNativeModules()).toContain('router');
    }
  });

  it('detects sona package', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    const sonaMod = accel.getNativeModule('sona');
    if (sonaMod) {
      expect(accel.getNativeModules()).toContain('sona');
    }
  });

  it('reports missing modules', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    const missing = accel.getMissingModules();
    expect(accel.getNativeModules().length + missing.length).toBe(11);
    if (accel.getNativeModules().length > 0) {
      expect(missing).toContain('rvfWasm');
    }
  });

  it('computes correct degradation level based on available packages', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    const nativeCount = accel.getNativeModules().length;
    if (nativeCount === 11) {
      expect(accel.level).toBe(DegradationLevel.Full);
    } else if (nativeCount >= 6) {
      expect(accel.level).toBe(DegradationLevel.Learning);
    } else if (nativeCount >= 1) {
      expect(accel.level).toBe(DegradationLevel.Static);
    } else {
      expect(accel.level).toBe(DegradationLevel.Minimal);
    }
  });

  it('returns null for unavailable native module', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    expect(accel.getNativeModule('rvfWasm')).toBeNull();
  });
});
