import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runCoordinatorContractTests } from '../../shared/coordination/coordinator_test_suite.ts';
import { LocalCoordinator } from './local_coordinator.ts';
import { InvalidCoordinatorValueKeyError } from './local_coordinator_errors.ts';

describe('LocalCoordinator', () => {
  runCoordinatorContractTests({
    create: async () => {
      const directory = await mkdtemp(join(tmpdir(), 'local-coordinator-'));
      vi.useFakeTimers({ toFake: ['Date'] });
      return {
        coordinator: new LocalCoordinator({ directory }),
        advance: (ms) => {
          vi.setSystemTime(Date.now() + ms);
        },
        dispose: async () => {
          vi.useRealTimers();
          await rm(directory, { recursive: true, force: true });
        },
      };
    },
  });

  it('keeps values across coordinators over one directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'local-coordinator-'));
    try {
      const write = { key: '.shared/deployment/head.json', expectedHash: null, value: 'one' };
      await new LocalCoordinator({ directory }).compareAndSwap([write], null);
      expect(await new LocalCoordinator({ directory }).readValues([write.key], null)).toEqual(
        new Map([[write.key, 'one']]),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    '',
    '/etc/passwd',
    '../outside.json',
    'a/../../outside.json',
    '.locks',
    '.locks/coordination.sqlite',
  ])('rejects the value key %j', async (key) => {
    const coordinator = new LocalCoordinator({ directory: tmpdir() });
    await expect(coordinator.readValues([key], null)).rejects.toSatisfy(
      InvalidCoordinatorValueKeyError.is,
    );
  });
});
