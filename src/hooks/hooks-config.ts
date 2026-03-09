import * as path from 'node:path';

interface HookEntry {
  readonly matcher: string;
  readonly type: 'command';
  readonly command: string;
  readonly timeout: number;
}

interface HooksConfig {
  readonly hooks: {
    readonly PreToolUse: readonly HookEntry[];
    readonly PostToolUse: readonly HookEntry[];
  };
}

/**
 * Generate Claude Code hooks.json configuration for ADR-1 scope (2 hooks).
 * Points hook commands to the shell scripts in the harness hooks directory.
 */
export function generateHooksConfig(harnessDir: string): HooksConfig {
  const hooksDir = path.join(harnessDir, 'scripts', 'hooks');

  return {
    hooks: {
      PreToolUse: [
        {
          matcher: '^Task$',
          type: 'command',
          command: `${hooksDir}/pre-task.sh`,
          timeout: 2000,
        },
      ],
      PostToolUse: [
        {
          matcher: '^Task$',
          type: 'command',
          command: `${hooksDir}/post-task.sh`,
          timeout: 2000,
        },
      ],
    },
  };
}
