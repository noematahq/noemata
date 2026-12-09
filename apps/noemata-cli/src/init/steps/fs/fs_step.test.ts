import { select } from '@clack/prompts';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { runFSStep } from './fs_step.ts';

vi.mock('@clack/prompts', () => ({
  select: vi.fn(),
  isCancel: (value: unknown) => typeof value === 'symbol',
  cancel: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());

it.each([
  ['local', { local: {} }],
  ['remote_disk', { remote: { disk: true } }],
  ['remote', { remote: {} }],
] as const)('writes the %s choice', async (choice, fs) => {
  vi.mocked(select).mockResolvedValue(choice);
  const existing: ProjectConfig = { fs: { remote: { disk: true } } };
  expect(await runFSStep(existing)).toEqual({ fs });
});

it.each([
  [{}, 'local'],
  [{ fs: { remote: {} } }, 'remote'],
  [{ fs: { remote: { disk: true } } }, 'remote_disk'],
] satisfies [ProjectConfig, string][])(
  'offers the current mode of %j',
  async (existing, initialValue) => {
    vi.mocked(select).mockResolvedValue('local');
    await runFSStep(existing);
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ initialValue }));
  },
);
