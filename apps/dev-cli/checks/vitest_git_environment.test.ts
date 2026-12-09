import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const rootDir = path.resolve(import.meta.dirname, '../../..');
const setupModulePath = path.join(rootDir, 'vitest.git_environment.ts');
const { default: setup } = (await import(/* @vite-ignore */ setupModulePath)) as {
  default: () => void;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

it('removes the variables git exports to a hook and keeps the others', () => {
  vi.stubEnv('GIT_DIR', '/repo/.git/worktrees/feature');
  vi.stubEnv('GIT_PREFIX', '');
  vi.stubEnv('GIT_EXEC_PATH', '/usr/libexec/git-core');
  vi.stubEnv('GIT_CONFIG_PARAMETERS', "'core.hooksPath'='/hooks'");
  vi.stubEnv('NOEMATA_GIT_ENVIRONMENT_TEST', 'kept');

  setup();

  expect(
    Object.entries(process.env).filter(
      ([name]) => name.startsWith('GIT_') || name === 'NOEMATA_GIT_ENVIRONMENT_TEST',
    ),
  ).toEqual([['NOEMATA_GIT_ENVIRONMENT_TEST', 'kept']]);
});
