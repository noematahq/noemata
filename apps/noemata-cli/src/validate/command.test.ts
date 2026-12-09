import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { gracefulExit } from 'exit-hook';
import type {
  ParsedArgs,
  RunCallback,
  RunConfig,
  RunOptionsConfig,
} from '@noemata/app-bootstrap/types.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { resolveProject } from '../project/resolve_project.ts';
import { runTest } from '../test/command.ts';
import { runFilesTests } from '../test/files.ts';
import { runTests } from '../test/run_tests.ts';
import { runEditHook } from '../checks/edit_hook.ts';
import { runValidate } from './command.ts';
import { runFilesValidation } from './files.ts';

const inputs = vi.hoisted(() => ({ argv: [] as string[] }));

vi.mock('@noemata/app-bootstrap/run.ts', () => ({
  run: async <O extends RunOptionsConfig>(callback: RunCallback<O>, config: RunConfig<O>) => {
    const parsed = parseArgs({
      args: inputs.argv,
      options: config.options,
      allowNegative: config.allowNegative,
    });
    // parseArgs returns a broad union; these values were parsed with the callback's option schema.
    const args = {
      values: { debug: false, trace: false, silent: false, help: false, ...parsed.values },
      positionals: parsed.positionals,
    } as ParsedArgs<O>;
    const lifetime = new AbortController();
    try {
      await callback({
        args,
        logger: new ServerLoggerProvider({ format: 'json' }).get(),
        resourceAttributes: null,
        signal: lifetime.signal,
        development: null,
      });
    } finally {
      lifetime.abort();
    }
  },
}));
vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../project/resolve_project.ts', () => ({ resolveProject: vi.fn() }));
vi.mock('./files.ts', () => ({ runFilesValidation: vi.fn() }));
vi.mock('../test/files.ts', () => ({ runFilesTests: vi.fn() }));
vi.mock('../checks/edit_hook.ts', () => ({ runEditHook: vi.fn() }));
vi.mock('../test/run_tests.ts', () => ({ runTests: vi.fn() }));
vi.mock('../checks/progress.ts', () => ({ startCheckProgress: () => ({ stop: vi.fn() }) }));
vi.mock('exit-hook', () => ({ gracefulExit: vi.fn() }));

describe('validation mode', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'noemata-validate-command-'));
    await mkdir(join(dir, '@frames'));
    await writeFile(join(dir, '@frames/index.frame.json'), '{"view":{"tables":{}}}');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    inputs.argv = [];
    await writeFile(join(dir, '@frames/index.frame.json'), '{"view":{"tables":{}}}');
    vi.mocked(resolveProject).mockResolvedValue({
      name: 'project',
      dir,
      config: {
        db: { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
        fs: { local: {} },
      },
      local: {},
      worktreeName: null,
    });
  });

  it('runs static checks by default', async () => {
    await runValidate();
    expect(runTests).not.toHaveBeenCalled();
  });

  it('tests the workspace against the backend', async () => {
    await runTest();
    expect(runTests).toHaveBeenCalledOnce();
  });

  it.each(['validate', 'test'] as const)('rejects static errors in %s', async (command) => {
    await writeFile(
      join(dir, '@frames/index.frame.json'),
      '{"view":{"tables":{}},"page":{"@block/does-not-exist":{}}}',
    );
    await (command === 'test' ? runTest() : runValidate());
    expect(gracefulExit).toHaveBeenCalledWith(1);
    expect(runTests).not.toHaveBeenCalled();
  });

  it.each([
    { command: 'validate', argv: ['--files', 'index.frame.json'] },
    { command: 'test', argv: ['--files', 'index.frame.json'] },
    { command: 'validate', argv: ['--changed'] },
    {
      command: 'test',
      argv: ['--changed', '--files', 'other.frame.json'],
    },
  ] as const)('selects the mode for $command $argv', async ({ command, argv }) => {
    inputs.argv = [...argv];
    await (command === 'test' ? runTest() : runValidate());
    expect(command === 'test' ? runFilesTests : runFilesValidation).toHaveBeenCalledWith(
      expect.objectContaining({
        changed: argv.some((arg) => arg === '--changed'),
        fileInputs: inputs.argv.includes('--files')
          ? [inputs.argv[inputs.argv.indexOf('--files') + 1]]
          : [],
      }),
    );
    expect(runTests).not.toHaveBeenCalled();
  });

  it('dispatches the configured hook independently of manual validation', async () => {
    inputs.argv = ['--hook'];
    await runValidate();
    expect(runEditHook).toHaveBeenCalledWith(expect.objectContaining({ tests: null }));
    expect(runFilesValidation).not.toHaveBeenCalled();
  });

  it('passes test-only flags to the test handler', async () => {
    inputs.argv = [
      '--changed',
      '--route',
      'services/checkout',
      '--case',
      '{"route":"services/checkout"}',
      '--window',
      '1h',
      '--concurrency',
      '3',
      '--no-round-timerange',
    ];
    await runTest();
    expect(runFilesTests).toHaveBeenCalledWith(
      expect.objectContaining({
        routes: ['services/checkout'],
        cases: [{ route: 'services/checkout' }],
        maxWindowMs: 3600000,
        concurrency: 3,
        roundTimerange: false,
      }),
    );
    expect(runFilesValidation).not.toHaveBeenCalled();
  });

  it.each([
    '--online',
    '--offline',
    '--window',
    '--route',
    '--case',
    '--concurrency',
    '--no-round-timerange',
  ])('rejects %s on validate', async (flag) => {
    inputs.argv = [flag];
    await expect(runValidate()).rejects.toThrow('Unknown option');
  });
});
