import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

// The settings-root resolution shells out to git; mock it so these tests are
// hermetic. The default returns the project dir (the no-git/no-manifest case);
// a dedicated test overrides it to exercise a repo-root install.
vi.mock('./frame_validation_hook.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof FrameValidationHookModule>()),
  resolveHookSettingsDir: vi.fn(),
}));

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock('../../project/collect_projects.ts', () => ({
  collectProjects: vi.fn(async () => ({ projects: [], stale: [] })),
}));

import type * as ClackPrompts from '@clack/prompts';
import { log } from '@clack/prompts';
import type { ClaudeCodeSettings } from '@noemata/integrations/claude_code/settings.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { loadIntegrations } from '../../integrations/load_integrations.ts';
import { collectProjects } from '../../project/collect_projects.ts';
import type { LoadedIntegration } from '../../integrations/loaded_integration.ts';
import { requireIntegration } from '../../testing/stand_in_integration.ts';
import type * as FrameValidationHookModule from './frame_validation_hook.ts';
import { resolveHookSettingsDir } from './frame_validation_hook.ts';
import { frameValidationHookEdit } from './hook_edit.ts';

describe('frameValidationHookEdit', () => {
  let claudeCode: LoadedIntegration;
  let projectDir: string;

  beforeAll(async () => {
    claudeCode = requireIntegration(await loadIntegrations(), 'claude_code');
  });

  beforeEach(async () => {
    projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-hook-edit-'));
    (resolveHookSettingsDir as Mock).mockImplementation(async (dir: string) => dir);
  });

  afterEach(async () => {
    await fsp.rm(projectDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  const project = (settings: ClaudeCodeSettings): Project => ({
    name: 'p',
    dir: projectDir,
    config: { integrations: { installed: { claude_code: { ...settings } } } },
    local: {},
    worktreeName: null,
  });

  it('installs the hook by default, in the project dir when there is no root above it', async () => {
    const edit = await frameValidationHookEdit(project({}), claudeCode);

    expect(edit.path).toBe(path.join(projectDir, '.claude', 'settings.json'));
    const parsed = JSON.parse((await edit.compute(null))!);
    const entry = parsed.hooks.PostToolUse[0];
    expect(entry.matcher).toBe('Edit|Write|MultiEdit');
    expect(entry.hooks[0].command).toContain('validate --hook');
  });

  it('writes the hook to the resolved root (e.g. the git repo root)', async () => {
    (resolveHookSettingsDir as Mock).mockResolvedValue('/repo');
    const edit = await frameValidationHookEdit(project({}), claudeCode);
    expect(edit.path).toBe(path.join('/repo', '.claude', 'settings.json'));
  });

  it('skips a sibling project whose Claude Code settings are invalid, with a warning', async () => {
    const sibling: Project = {
      name: 'sibling',
      dir: path.join(projectDir, 'sibling'),
      config: { integrations: { installed: { claude_code: { redact: true } } } },
      local: {},
      worktreeName: null,
    };
    (collectProjects as Mock).mockResolvedValueOnce({
      projects: [{ project: sibling, isCurrent: false }],
      stale: [],
    });

    const edit = await frameValidationHookEdit(
      project({ hooks: { validate_frames_on_edit: 'none' } }),
      claudeCode,
    );

    expect(edit.description).toBe('Remove the Noemata frame-validation hook');
    const warning = (log.warn as Mock).mock.calls.at(0)?.[0];
    expect(warning).toContain(sibling.dir);
    expect(warning).toContain('integrations.installed.claude_code');
  });

  it('removes the hook when validate_frames_on_edit is none', async () => {
    const edit = await frameValidationHookEdit(
      project({ hooks: { validate_frames_on_edit: 'none' } }),
      claudeCode,
    );
    const existing = JSON.stringify({
      hooks: {
        PostToolUse: [
          {
            matcher: 'Edit|Write|MultiEdit',
            hooks: [{ type: 'command', command: 'noemata validate --hook' }],
          },
        ],
      },
    });
    const parsed = JSON.parse((await edit.compute(existing))!);
    expect(parsed.hooks).toBeUndefined();
  });
});
