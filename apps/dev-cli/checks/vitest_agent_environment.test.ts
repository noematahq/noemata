import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const rootDir = path.resolve(import.meta.dirname, '../../..');
const setupModulePath = path.join(rootDir, 'vitest.agent_environment.ts');
const { default: setup } = (await import(/* @vite-ignore */ setupModulePath)) as {
  default: () => void;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

it('removes the agent session ID and keeps the other Noemata variables', () => {
  vi.stubEnv('NOEMATA_AGENT_SESSION_ID', '0b9c6f4e-3d1a-4c55-9a52-6f0e1d2c3b4a');
  vi.stubEnv('NOEMATA_AGENT_ENVIRONMENT_TEST', 'kept');

  setup();

  expect(Object.entries(process.env).filter(([name]) => name.startsWith('NOEMATA_AGENT_'))).toEqual(
    [['NOEMATA_AGENT_ENVIRONMENT_TEST', 'kept']],
  );
});
