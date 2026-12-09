import { expect, it } from 'vitest';
import { browserWorkerPoolConfig } from './browser_worker_pool_config.ts';

it('uses browser kind defaults and preserves authored kind settings', () => {
  expect({
    defaults: browserWorkerPoolConfig({ enabled: true, kinds: {} }),
    authored: browserWorkerPoolConfig({
      enabled: true,
      kinds: { sql: { max_threads: 4 }, other: { max_threads: 3 } },
    }).kinds,
  }).toEqual({
    defaults: {
      enabled: true,
      kinds: {
        sql: { min_threads: 4, max_threads: 8, idle_timeout_ms: 1_800_000 },
      },
    },
    authored: {
      sql: { min_threads: 4, max_threads: 4, idle_timeout_ms: 1_800_000 },
      other: { max_threads: 3 },
    },
  });
});
