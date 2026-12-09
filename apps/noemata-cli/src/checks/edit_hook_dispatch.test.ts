import { beforeEach, expect, it, vi } from 'vitest';
import { gracefulExit } from 'exit-hook';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { readClaudeCodeSettings } from '../init/claude_code_hook/claude_code_settings.ts';
import { stubLoadedIntegration } from '../testing/stand_in_integration.ts';
import { validateAffectedFrames } from '../validate/validate_affected.ts';
import { testAffectedFrames } from '../test/test_affected.ts';
import { defaultTestConfiguration } from '../test/configuration.ts';
import { runEditHook } from './edit_hook.ts';

vi.mock('../util/read_stdin.ts', () => ({
  readStdin: async () =>
    JSON.stringify({
      cwd: '/project',
      tool_input: { file_path: '/project/@frames/index.frame.json' },
    }),
}));
vi.mock('../project/project_files.ts', () => ({
  getProject: async () => ({ name: 'project', dir: '/project', config: { fs: { local: {} } } }),
}));
vi.mock('../init/integration_contributions.ts', () => ({
  resolveProjectIntegrations: async () => ({ enabled: [stubLoadedIntegration('claude_code')] }),
}));
vi.mock('../init/claude_code_hook/claude_code_settings.ts', () => ({
  readClaudeCodeSettings: vi.fn(),
}));
vi.mock('../validate/validate_affected.ts', () => ({ validateAffectedFrames: vi.fn() }));
vi.mock('../test/test_affected.ts', () => ({ testAffectedFrames: vi.fn() }));
vi.mock('exit-hook', () => ({ gracefulExit: vi.fn() }));

const EMPTY = {
  validation: { errors: [], warnings: [] },
  tests: { errors: [], warnings: [] },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(validateAffectedFrames).mockResolvedValue({
    completed: EMPTY,
  });
  vi.mocked(testAffectedFrames).mockResolvedValue({
    completed: EMPTY,
  });
});

it.each([
  { mode: 'offline', validate: 1, test: 0 },
  { mode: 'online', validate: 0, test: 1 },
  { mode: 'none', validate: 0, test: 0 },
] as const)(
  'maps the authored $mode hook mode to its operation',
  async ({ mode, validate, test }) => {
    vi.mocked(readClaudeCodeSettings).mockReturnValue({ hooks: { validate_frames_on_edit: mode } });
    const lifetime = new AbortController();
    try {
      await runEditHook({
        logger: new ServerLoggerProvider({ format: 'json' }).get(),
        signal: lifetime.signal,
        tests: null,
      });
    } finally {
      lifetime.abort();
    }
    expect(validateAffectedFrames).toHaveBeenCalledTimes(validate);
    expect(testAffectedFrames).toHaveBeenCalledTimes(test);
  },
);

it('runs explicit hook tests even when the configured hook is disabled', async () => {
  vi.mocked(readClaudeCodeSettings).mockReturnValue({ hooks: { validate_frames_on_edit: 'none' } });
  const lifetime = new AbortController();
  try {
    await runEditHook({
      logger: new ServerLoggerProvider({ format: 'json' }).get(),
      signal: lifetime.signal,
      tests: defaultTestConfiguration(),
    });
  } finally {
    lifetime.abort();
  }
  expect(testAffectedFrames).toHaveBeenCalledWith(
    expect.objectContaining({ routes: [], cases: [] }),
  );
  expect(validateAffectedFrames).not.toHaveBeenCalled();
});

it('keeps backend failures from blocking the edit hook', async () => {
  vi.mocked(readClaudeCodeSettings).mockReturnValue({
    hooks: { validate_frames_on_edit: 'online' },
  });
  vi.mocked(testAffectedFrames).mockRejectedValue(new Error('Backend unavailable'));
  const lifetime = new AbortController();
  try {
    await runEditHook({
      logger: new ServerLoggerProvider({ format: 'json' }).get(),
      signal: lifetime.signal,
      tests: null,
    });
  } finally {
    lifetime.abort();
  }
  expect(gracefulExit).toHaveBeenCalledWith(0);
});
