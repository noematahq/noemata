import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import * as clack from '@clack/prompts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { resolveProject } from '../project/resolve_project.ts';
import { runFilesTests } from '../test/files.ts';
import { defaultTestConfiguration } from '../test/configuration.ts';
import { testAffectedFrames } from '../test/test_affected.ts';
import { changedDraftPaths } from './changed_draft_paths.ts';
import { runFilesValidation } from './files.ts';
import { validateAffectedFrames } from './validate_affected.ts';

vi.mock('../project/resolve_project.ts', () => ({ resolveProject: vi.fn() }));
vi.mock('./changed_draft_paths.ts', () => ({ changedDraftPaths: vi.fn() }));
vi.mock('./validate_affected.ts', () => ({ validateAffectedFrames: vi.fn() }));
vi.mock('../test/test_affected.ts', () => ({ testAffectedFrames: vi.fn() }));
vi.mock('../init/integration_contributions.ts', () => ({
  resolveProjectIntegrations: async () => ({ enabled: [] }),
}));
vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../checks/progress.ts', () => ({ startCheckProgress: () => ({ stop: vi.fn() }) }));

const projectDir = path.resolve('project');
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveProject).mockResolvedValue({
    name: 'project',
    dir: projectDir,
    config: { fs: { local: {} } },
    local: {},
    worktreeName: null,
  });
  vi.mocked(changedDraftPaths).mockResolvedValue([]);
  vi.mocked(validateAffectedFrames).mockResolvedValue({ noFrames: {} });
  vi.mocked(testAffectedFrames).mockResolvedValue({ noFrames: {} });
});

async function check(files: string[], command: 'validate' | 'test' = 'validate'): Promise<void> {
  const lifetime = new AbortController();
  try {
    const selection = {
      logger: new ServerLoggerProvider({ format: 'json' }).get(),
      signal: lifetime.signal,
      progress: { mode: 'lines' as const, more: false },
      changed: true,
      fileInputs: files,
      projectDir,
    };
    if (command === 'test') {
      await runFilesTests({ ...selection, ...defaultTestConfiguration() });
    } else {
      await runFilesValidation(selection);
    }
  } finally {
    lifetime.abort();
  }
}

it('does not validate an unchanged draft', async () => {
  await check([]);
  expect(validateAffectedFrames).not.toHaveBeenCalled();
  expect(clack.outro).toHaveBeenCalledWith('No changed draft files.');
});

it.each(['validate', 'test'] as const)(
  'combines explicit inputs with project-relative draft paths (%s)',
  async (command) => {
    vi.mocked(changedDraftPaths).mockResolvedValue([
      '@frames/deleted.frame.json',
      '@frames/edited.frame.json',
    ]);
    await check(['@frames/explicit.frame.json'], command);
    expect(command === 'test' ? testAffectedFrames : validateAffectedFrames).toHaveBeenCalledWith(
      expect.objectContaining({
        fileInputs: [
          '@frames/explicit.frame.json',
          path.join(projectDir, '@frames/deleted.frame.json'),
          path.join(projectDir, '@frames/edited.frame.json'),
        ],
      }),
    );
  },
);

it('checks explicit inputs even when the draft is unchanged', async () => {
  await check(['@frames/explicit.frame.json']);
  expect(validateAffectedFrames).toHaveBeenCalledWith(
    expect.objectContaining({ fileInputs: ['@frames/explicit.frame.json'] }),
  );
});
