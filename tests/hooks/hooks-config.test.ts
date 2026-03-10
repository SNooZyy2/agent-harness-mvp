import { describe, it, expect } from 'vitest';
import { generateHooksConfig } from '../../src/hooks/hooks-config.js';

describe('generateHooksConfig', () => {
  it('generates valid hooks.json structure (ADR-002)', () => {
    const config = generateHooksConfig('/path/to/harness');
    expect(config.hooks).toBeDefined();
    expect(config.hooks.PreToolUse).toBeDefined();
    expect(config.hooks.PostToolUse).toBeDefined();
  });

  it('PreToolUse matches ^Task$ pattern', () => {
    const config = generateHooksConfig('/path/to/harness');
    const preHook = config.hooks.PreToolUse[0];
    expect(preHook.matcher).toBe('^Task$');
  });

  it('PostToolUse matches ^Task$ pattern', () => {
    const config = generateHooksConfig('/path/to/harness');
    const postHook = config.hooks.PostToolUse[0];
    expect(postHook.matcher).toBe('^Task$');
  });

  it('hooks use command type', () => {
    const config = generateHooksConfig('/path/to/harness');
    expect(config.hooks.PreToolUse[0].type).toBe('command');
    expect(config.hooks.PostToolUse[0].type).toBe('command');
  });

  it('hooks have 2000ms timeout (ADR-002: --max-time 2)', () => {
    const config = generateHooksConfig('/path/to/harness');
    expect(config.hooks.PreToolUse[0].timeout).toBe(2000);
    expect(config.hooks.PostToolUse[0].timeout).toBe(2000);
  });

  it('commands point to hooks directory relative to harness dir', () => {
    const config = generateHooksConfig('/opt/harness');
    expect(config.hooks.PreToolUse[0].command).toContain('/opt/harness/');
    expect(config.hooks.PreToolUse[0].command).toContain('pre-task.sh');
    expect(config.hooks.PostToolUse[0].command).toContain('post-task.sh');
  });

  it('ADR-1 scope has exactly 2 hooks (pre-task + post-task)', () => {
    const config = generateHooksConfig('/path/to/harness');
    expect(config.hooks.PreToolUse).toHaveLength(1);
    expect(config.hooks.PostToolUse).toHaveLength(1);
  });

  it('uses $HARNESS_DIR variable when no explicit path provided (m4)', () => {
    const config = generateHooksConfig();
    expect(config.hooks.PreToolUse[0].command).toBe('$HARNESS_DIR/scripts/hooks/pre-task.sh');
    expect(config.hooks.PostToolUse[0].command).toBe('$HARNESS_DIR/scripts/hooks/post-task.sh');
  });
});
