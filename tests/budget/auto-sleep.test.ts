import { describe, it, expect, beforeEach } from 'vitest';
import { AutoSleepHandler } from '../../src/budget/auto-sleep.js';

describe('AutoSleepHandler', () => {
  let handler: AutoSleepHandler;
  let sleepCalled: boolean;
  let wakeCalled: boolean;

  beforeEach(() => {
    sleepCalled = false;
    wakeCalled = false;
    handler = new AutoSleepHandler({
      idleTimeoutMs: 100, // short for testing
      onSleep: () => { sleepCalled = true; },
      onWake: () => { wakeCalled = true; },
    });
  });

  it('starts in awake state', () => {
    expect(handler.isSleeping()).toBe(false);
  });

  it('triggers sleep after idle timeout', async () => {
    handler.start();
    await new Promise(r => setTimeout(r, 150));
    expect(sleepCalled).toBe(true);
    expect(handler.isSleeping()).toBe(true);
    handler.stop();
  });

  it('resets idle timer on activity', async () => {
    handler.start();
    await new Promise(r => setTimeout(r, 60));
    handler.recordActivity();
    await new Promise(r => setTimeout(r, 60));
    // Should NOT have slept — activity reset the timer
    expect(sleepCalled).toBe(false);
    handler.stop();
  });

  it('wakes on activity after sleeping', async () => {
    handler.start();
    await new Promise(r => setTimeout(r, 150));
    expect(handler.isSleeping()).toBe(true);
    handler.recordActivity();
    expect(handler.isSleeping()).toBe(false);
    expect(wakeCalled).toBe(true);
    handler.stop();
  });

  it('reports time since last activity', () => {
    handler.recordActivity();
    const idle = handler.getIdleMs();
    expect(idle).toBeLessThan(50);
  });

  it('stop clears the timer', () => {
    handler.start();
    handler.stop();
    expect(handler.isSleeping()).toBe(false);
  });
});
