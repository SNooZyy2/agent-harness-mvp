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
    readonly UserPromptSubmit: readonly HookEntry[];
    readonly SessionStart: readonly HookEntry[];
    readonly Stop: readonly HookEntry[];
  };
}

/**
 * Generate Claude Code hooks.json configuration for ADR-1 scope (2 hooks).
 * Uses $HARNESS_DIR variable in paths so hooks.json is portable (ADR-002 m4).
 */
export function generateHooksConfig(harnessDir?: string): HooksConfig {
  const dirRef = harnessDir
    ? path.join(harnessDir, 'scripts', 'hooks')
    : '$HARNESS_DIR/scripts/hooks';

  return {
    hooks: {
      PreToolUse: [
        {
          matcher: '^Task$',
          type: 'command',
          command: `${dirRef}/pre-task.sh`,
          timeout: 2000,
        },
        {
          matcher: '^Bash$',
          type: 'command',
          command: `${dirRef}/guard.sh`,
          timeout: 1000,
        },
      ],
      PostToolUse: [
        {
          matcher: '^Task$',
          type: 'command',
          command: `${dirRef}/post-task.sh`,
          timeout: 2000,
        },
        {
          matcher: 'Write|Edit|Read|Grep|Glob',
          type: 'command',
          command: `${dirRef}/record.sh`,
          timeout: 1000,
        },
      ],
      UserPromptSubmit: [
        {
          matcher: '',
          type: 'command',
          command: `${dirRef}/route.sh`,
          timeout: 2000,
        },
      ],
      SessionStart: [
        {
          matcher: '',
          type: 'command',
          command: `${dirRef}/init.sh`,
          timeout: 5000,
        },
      ],
      Stop: [
        {
          matcher: '',
          type: 'command',
          command: `${dirRef}/shutdown.sh`,
          timeout: 5000,
        },
      ],
    },
  };
}
