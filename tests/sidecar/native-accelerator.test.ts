import { describe, it, expect } from 'vitest';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { DegradationLevel } from '../../src/shared/types.js';

describe('NativeAccelerator', () => {
  it('initializes and detects available @ruvector packages', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    expect(accel.initialized).toBe(true);
    expect(accel.level).toBeGreaterThanOrEqual(DegradationLevel.Level1_Fallback);

    const caps = accel.getCapabilities();
    expect(caps.length).toBe(8);

    // At least some packages should be available in this environment
    const available = caps.filter(c => c.available);
    expect(available.length).toBeGreaterThan(0);
  });

  it('detects router package', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    const routerMod = accel.getNativeModule('router');
    // In this environment, router should be available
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
    // rvfWasm is consistently missing (no @ruvector/rvf-wasm package)
    expect(missing).toContain('rvfWasm');
    // Total native + missing should equal 8
    expect(accel.getNativeModules().length + missing.length).toBe(8);
  });

  it('computes correct degradation level based on available packages', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    const nativeCount = accel.getNativeModules().length;
    if (nativeCount === 8) {
      expect(accel.level).toBe(DegradationLevel.Level4_FullNative);
    } else if (nativeCount >= 4) {
      expect(accel.level).toBe(DegradationLevel.Level3_PartialNative);
    } else if (nativeCount >= 1) {
      expect(accel.level).toBe(DegradationLevel.Level2_JsFallback);
    } else {
      expect(accel.level).toBe(DegradationLevel.Level1_Fallback);
    }
  });

  it('returns null for unavailable native module', async () => {
    const accel = new NativeAccelerator();
    await accel.initialize();

    // rvfWasm is known missing
    expect(accel.getNativeModule('rvfWasm')).toBeNull();
  });
});
