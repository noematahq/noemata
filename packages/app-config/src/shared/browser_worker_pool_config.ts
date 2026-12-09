import type { WorkerPoolConfig } from '@noemata/workers/worker_pool_types.ts';
import type { WorkerBackendBrowserOptions } from '@noemata/workers/worker_pool_backend.ts';
import { withKindDefaults } from '@noemata/workers/worker_kind_defaults.ts';

/**
 * The browser's SQL pool, under the fields the server config sets: threads start
 * with the pool and stay for the whole session, so a burst of panel queries
 * finds them running instead of paying a thread start each.
 */
const SQL_POOL_DEFAULTS = {
  min_threads: 4,
  max_threads: 8,
  idle_timeout_ms: 30 * 60_000,
};

/**
 * A tab's worker pools from its bootstrap data. The server validates the same
 * config at startup, so a tab never starts a pool it cannot run.
 */
export function browserWorkerPoolConfig(
  workers: WorkerPoolConfig<WorkerBackendBrowserOptions> | undefined,
): WorkerPoolConfig<WorkerBackendBrowserOptions> {
  return {
    enabled: workers?.enabled ?? false,
    kinds: {
      ...workers?.kinds,
      sql: withKindDefaults(SQL_POOL_DEFAULTS, workers?.kinds?.sql),
    },
  };
}
