import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const rootDir = path.resolve(import.meta.dirname, '../../..');
const setupModulePath = path.join(rootDir, 'vitest.compile_cache.ts');
const { default: setup } = (await import(/* @vite-ignore */ setupModulePath)) as {
  default: () => void;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

/** `NODE_COMPILE_CACHE` after the setup runs with the given variables. */
function compileCacheAfterSetup(env: Record<string, string | undefined>): string | undefined {
  vi.stubEnv('NODE_COMPILE_CACHE', env.NODE_COMPILE_CACHE);
  vi.stubEnv('NODE_DISABLE_COMPILE_CACHE', env.NODE_DISABLE_COMPILE_CACHE);
  setup();
  return process.env.NODE_COMPILE_CACHE;
}

it('points the compile cache at node_modules/.cache unless the environment chose', () => {
  expect({
    unset: compileCacheAfterSetup({}),
    set: compileCacheAfterSetup({ NODE_COMPILE_CACHE: '/tmp/own-cache' }),
    disabled: compileCacheAfterSetup({ NODE_DISABLE_COMPILE_CACHE: '1' }),
  }).toEqual({
    unset: path.join(rootDir, 'node_modules', '.cache', 'node-compile-cache'),
    set: '/tmp/own-cache',
    disabled: undefined,
  });
});
