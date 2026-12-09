import { beforeAll, describe, expect, it } from 'vitest';
import type { ClaudeCodeSettings } from '@noemata/integrations/claude_code/settings.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { loadIntegrations } from '../../integrations/load_integrations.ts';
import type { LoadedIntegration } from '../../integrations/loaded_integration.ts';
import { requireIntegration } from '../../testing/stand_in_integration.ts';
import {
  computeFrameValidationHook,
  FRAME_VALIDATION_HOOK_MARKER,
  frameValidationHookCommand,
  inTreeInvocation,
  pickSettingsRoot,
  projectWantsFrameValidationHook,
} from './frame_validation_hook.ts';

const COMMAND = 'noemata validate --hook';

/** A settings.json with the user's own hooks and an unrelated permission. */
const USER_SETTINGS = JSON.stringify(
  {
    permissions: { allow: ['Bash(pnpm *)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.ts' }] }],
      PostToolUse: [
        { matcher: 'Skill', hooks: [{ type: 'command', command: 'quality-gates.ts' }] },
      ],
    },
  },
  null,
  2,
);

function parse(content: string | null): Record<string, unknown> {
  if (content === null) {
    throw new Error('expected content, got null');
  }
  return JSON.parse(content) as Record<string, unknown>;
}

function postToolUse(settings: Record<string, unknown>): Array<Record<string, unknown>> {
  const hooks = settings.hooks as { PostToolUse?: Array<Record<string, unknown>> } | undefined;
  return hooks?.PostToolUse ?? [];
}

function commandsOf(entry: Record<string, unknown>): string[] {
  return (entry.hooks as Array<{ command: string }>).map((hook) => hook.command);
}

describe('frameValidationHookCommand', () => {
  it('appends the marker to the invocation', () => {
    expect(frameValidationHookCommand('noemata')).toBe(COMMAND);
    expect(frameValidationHookCommand('noemata')).toContain(FRAME_VALIDATION_HOOK_MARKER);
  });
});

describe('projectWantsFrameValidationHook', () => {
  let claudeCode: LoadedIntegration;

  beforeAll(async () => {
    claudeCode = requireIntegration(await loadIntegrations(), 'claude_code');
  });

  const projectWith = (claudeCode: ClaudeCodeSettings | undefined): Project => ({
    name: 'p',
    dir: '/p',
    config:
      claudeCode === undefined
        ? {}
        : { integrations: { installed: { claude_code: { ...claudeCode } } } },
    local: {},
    worktreeName: null,
  });

  it('wants it when Claude Code is installed and the mode is not none (default offline)', () => {
    expect(projectWantsFrameValidationHook(projectWith({}), claudeCode)).toBe(true);
    expect(
      projectWantsFrameValidationHook(
        projectWith({ hooks: { validate_frames_on_edit: 'online' } }),
        claudeCode,
      ),
    ).toBe(true);
  });

  it('does not want it when the mode is none', () => {
    expect(
      projectWantsFrameValidationHook(
        projectWith({ hooks: { validate_frames_on_edit: 'none' } }),
        claudeCode,
      ),
    ).toBe(false);
  });

  it('does not want it when Claude Code is not installed (the default never applies)', () => {
    expect(projectWantsFrameValidationHook(projectWith(undefined), claudeCode)).toBe(false);
  });
});

describe('inTreeInvocation', () => {
  it('points at a source checkout’s own CLI, relative to the settings root', () => {
    // The repo case: the hook must run the tree's CLI, not whichever build is
    // on PATH, whose block schema drifts from the tree's.
    expect(inTreeInvocation('/repo', '/repo/apps/noemata-cli/src/main.ts')).toBe(
      'node "$CLAUDE_PROJECT_DIR/apps/noemata-cli/src/main.ts"',
    );
  });

  it('resolves per checkout, so a worktree validates against itself', () => {
    // Same command text as the main checkout above — `$CLAUDE_PROJECT_DIR` is
    // what makes the committed settings.json land on the right tree.
    expect(
      inTreeInvocation(
        '/repo/.claude/worktrees/feature',
        '/repo/.claude/worktrees/feature/apps/noemata-cli/src/main.ts',
      ),
    ).toBe('node "$CLAUDE_PROJECT_DIR/apps/noemata-cli/src/main.ts"');
  });

  it('declines an out-of-tree CLI — a global install, or a sibling checkout', () => {
    expect(
      inTreeInvocation('/project', '/usr/local/lib/node_modules/noemata/main.js'),
    ).toBeUndefined();
    expect(
      inTreeInvocation('/repo/.claude/worktrees/a', '/repo/apps/noemata-cli/src/main.ts'),
    ).toBeUndefined();
  });

  it('declines a path that merely shares a prefix with the root', () => {
    expect(inTreeInvocation('/repo', '/repo-other/apps/noemata-cli/src/main.ts')).toBeUndefined();
  });

  it('addresses an installed package by its stable path', () => {
    expect(inTreeInvocation('/project', '/project/node_modules/noemata/main.js')).toBe(
      'node "$CLAUDE_PROJECT_DIR/node_modules/noemata/main.js"',
    );
  });
});

describe('pickSettingsRoot', () => {
  const projectDir = '/repo/projects/app';

  it('prefers the git repo root', () => {
    expect(pickSettingsRoot({ gitRoot: '/repo', manifestDir: '/repo', projectDir })).toBe('/repo');
  });

  it('falls back to the manifest dir when there is no git root', () => {
    expect(pickSettingsRoot({ gitRoot: null, manifestDir: '/work', projectDir })).toBe('/work');
  });

  it('falls back to the project dir when there is neither', () => {
    expect(pickSettingsRoot({ gitRoot: null, manifestDir: null, projectDir })).toBe(projectDir);
  });
});

describe('computeFrameValidationHook — install', () => {
  it('creates the hook when no settings file exists', () => {
    const result = parse(computeFrameValidationHook(null, { install: true, command: COMMAND }));
    expect(postToolUse(result)).toEqual([
      { matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: COMMAND }] },
    ]);
  });

  it('merges alongside the user’s own hooks and settings', () => {
    const result = parse(
      computeFrameValidationHook(USER_SETTINGS, { install: true, command: COMMAND }),
    );
    // Untouched: permissions and the Pre/PostToolUse entries the user authored.
    expect(result.permissions).toEqual({ allow: ['Bash(pnpm *)'] });
    const entries = postToolUse(result);
    expect(entries.map((e) => e.matcher)).toEqual(['Skill', 'Edit|Write|MultiEdit']);
    expect(commandsOf(entries[1]!)).toEqual([COMMAND]);
  });

  it('is idempotent — re-installing never duplicates our entry', () => {
    const once = computeFrameValidationHook(USER_SETTINGS, { install: true, command: COMMAND });
    const twice = computeFrameValidationHook(once, { install: true, command: COMMAND });
    expect(twice).toBe(once);
    const ours = postToolUse(parse(twice)).filter((e) =>
      commandsOf(e).some((c) => c.includes(FRAME_VALIDATION_HOOK_MARKER)),
    );
    expect(ours).toHaveLength(1);
  });

  it('rewrites a changed invocation in place', () => {
    const dev = 'node "/repo/apps/noemata-cli/src/main.ts" validate --hook';
    const installed = computeFrameValidationHook(USER_SETTINGS, {
      install: true,
      command: COMMAND,
    });
    const rewritten = parse(computeFrameValidationHook(installed, { install: true, command: dev }));
    const ours = postToolUse(rewritten).filter((e) =>
      commandsOf(e).some((c) => c.includes(FRAME_VALIDATION_HOOK_MARKER)),
    );
    expect(ours).toHaveLength(1);
    expect(commandsOf(ours[0]!)).toEqual([dev]);
  });

  it('leaves a settings.json that is not strict JSON untouched (no clobber)', () => {
    const commented = '{\n  // my hooks\n  "hooks": { "PostToolUse": [] }\n}';
    expect(computeFrameValidationHook(commented, { install: true, command: COMMAND })).toBeNull();
  });
});

describe('computeFrameValidationHook — remove', () => {
  it('drops only our entry, preserving the user’s hooks', () => {
    const installed = computeFrameValidationHook(USER_SETTINGS, {
      install: true,
      command: COMMAND,
    });
    const removed = parse(
      computeFrameValidationHook(installed, { install: false, command: COMMAND }),
    );
    const entries = postToolUse(removed);
    expect(entries.map((e) => e.matcher)).toEqual(['Skill']);
    expect(removed.permissions).toEqual({ allow: ['Bash(pnpm *)'] });
    // Removing our sole PostToolUse leaves the others; PreToolUse is untouched.
    expect((removed.hooks as { PreToolUse?: unknown }).PreToolUse).toBeDefined();
  });

  it('is a no-op when there is nothing of ours to remove', () => {
    expect(
      computeFrameValidationHook(USER_SETTINGS, { install: false, command: COMMAND }),
    ).toBeNull();
  });

  it('never creates a file just to remove a hook', () => {
    expect(computeFrameValidationHook(null, { install: false, command: COMMAND })).toBeNull();
  });

  it('drops an empty hooks object when our entry was the only hook', () => {
    const onlyOurs = JSON.stringify({ hooks: { PostToolUse: [] } });
    const installed = computeFrameValidationHook(onlyOurs, { install: true, command: COMMAND });
    const removed = parse(
      computeFrameValidationHook(installed, { install: false, command: COMMAND }),
    );
    expect(removed.hooks).toBeUndefined();
  });
});
