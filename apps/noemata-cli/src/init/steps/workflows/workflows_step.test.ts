import { confirm, select } from '@clack/prompts';
import { beforeEach, expect, it, vi } from 'vitest';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { defaultWorkflowsEnabled, runWorkflowsStep } from './workflows_step.ts';

vi.mock('@clack/prompts', () => ({
  confirm: vi.fn(),
  select: vi.fn(),
  isCancel: (value: unknown) => typeof value === 'symbol',
  cancel: vi.fn(),
  log: { info: vi.fn() },
}));

beforeEach(() => vi.resetAllMocks());

it.each([{}, { fs: { local: {} } }] satisfies ProjectConfig[])(
  'offers scheduling and asks for the workflows to run for %j',
  async (config) => {
    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(select).mockResolvedValue('non_local');
    expect(await runWorkflowsStep(config)).toEqual({
      ...config,
      workflows: { enabled: true, selection: 'non_local' },
    });
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: true }));
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ initialValue: 'all' }));
  },
);

it('offers the previous selection', async () => {
  vi.mocked(confirm).mockResolvedValue(true);
  vi.mocked(select).mockResolvedValue('local');
  const config = { workflows: { enabled: true, selection: 'local' } } satisfies ProjectConfig;
  expect(await runWorkflowsStep(config)).toEqual(config);
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ initialValue: 'local' }));
});

it('runs only the published workflows under fs.remote, dropping a local selection', async () => {
  vi.mocked(confirm).mockResolvedValue(true);
  const config = {
    fs: { remote: {} },
    workflows: { selection: 'all', max_concurrent_runs: 2 },
  } satisfies ProjectConfig;
  expect(await runWorkflowsStep(config)).toEqual({
    fs: { remote: {} },
    workflows: { enabled: true, max_concurrent_runs: 2 },
  });
  expect(select).not.toHaveBeenCalled();
});

it('preserves a previous decline and other workflow settings', async () => {
  const config = { workflows: { enabled: false, max_concurrent_runs: 2 } };
  vi.mocked(confirm).mockResolvedValue(false);
  expect(await runWorkflowsStep(config)).toEqual(config);
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: false }));
});

it.each([
  ['local', {}],
  ['non_local', { selection: 'non_local' }],
] as const)(
  'drops a %s selection under fs.remote when scheduling is declined unless it is non_local',
  async (selection, kept) => {
    vi.mocked(confirm).mockResolvedValue(false);
    expect(
      await runWorkflowsStep({ fs: { remote: {} }, workflows: { enabled: true, selection } }),
    ).toEqual({ fs: { remote: {} }, workflows: { ...kept, enabled: false } });
    expect(select).not.toHaveBeenCalled();
  },
);

it('records declining the initial offer without asking for the workflows to run', async () => {
  vi.mocked(confirm).mockResolvedValue(false);
  expect(await runWorkflowsStep({})).toEqual({ workflows: { enabled: false } });
  expect(select).not.toHaveBeenCalled();
});

it('defaults scheduling off and selects local workflows for a disk draft against the store', async () => {
  vi.mocked(confirm).mockResolvedValue(false);
  const config: ProjectConfig = { fs: { remote: { disk: true } } };
  expect(defaultWorkflowsEnabled(config)).toBe(false);
  expect(await runWorkflowsStep(config)).toEqual({
    ...config,
    workflows: { enabled: false, selection: 'local' },
  });
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: false }));
});

it.each([
  [undefined, 'local'],
  ['all', 'local'],
  ['non_local', 'non_local'],
] as const)(
  'writes a disk draft selection without prompting: %s becomes %s',
  async (previous, selection) => {
    vi.mocked(confirm).mockResolvedValue(true);
    const fs = { remote: { disk: true } };
    expect(
      await runWorkflowsStep({
        fs,
        workflows: previous === undefined ? {} : { selection: previous },
      }),
    ).toEqual({ fs, workflows: { enabled: true, selection } });
    expect(select).not.toHaveBeenCalled();
  },
);

it('cancels without changing the input config', async () => {
  vi.mocked(confirm).mockResolvedValue(Symbol('cancel'));
  const config = { workflows: { max_concurrent_runs: 2 } };
  await expect(runWorkflowsStep(config)).rejects.toBeInstanceOf(GracefulExitError);
  expect(config).toEqual({ workflows: { max_concurrent_runs: 2 } });
});
