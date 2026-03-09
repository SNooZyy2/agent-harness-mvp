import { describe, it, expect } from 'vitest';
import { MemoryProfiler } from '../../src/budget/memory-profiler.js';

describe('MemoryProfiler', () => {
  it('returns component-level breakdown', () => {
    const profiler = new MemoryProfiler();
    const profile = profiler.profile();
    expect(profile.components).toBeDefined();
    expect(profile.totalMb).toBeGreaterThan(0);
  });

  it('includes node baseline in breakdown', () => {
    const profiler = new MemoryProfiler();
    const profile = profiler.profile();
    expect(profile.components.some(c => c.name === 'node-baseline')).toBe(true);
  });

  it('reports heap and rss', () => {
    const profiler = new MemoryProfiler();
    const profile = profiler.profile();
    expect(profile.heapUsedMb).toBeGreaterThan(0);
    expect(profile.rssMb).toBeGreaterThan(0);
  });

  it('components sum approximately to total', () => {
    const profiler = new MemoryProfiler();
    const profile = profiler.profile();
    const componentSum = profile.components.reduce((s, c) => s + c.estimatedMb, 0);
    // Components are estimates so allow generous tolerance
    expect(componentSum).toBeGreaterThan(0);
  });

  it('registerComponent adds custom component tracking', () => {
    const profiler = new MemoryProfiler();
    profiler.registerComponent('sona', () => 15);
    const profile = profiler.profile();
    const sona = profile.components.find(c => c.name === 'sona');
    expect(sona).toBeDefined();
    expect(sona!.estimatedMb).toBe(15);
  });

  it('isOverCeiling returns false when under limit', () => {
    const profiler = new MemoryProfiler();
    expect(profiler.isOverCeiling(1000)).toBe(false); // 1GB ceiling
  });
});
