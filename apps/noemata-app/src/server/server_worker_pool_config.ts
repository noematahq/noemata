import type { WorkersConfig } from '@noemata/app-config/config/app/workers_config.ts';
import { withKindDefaults } from '@noemata/workers/worker_kind_defaults.ts';
import type { WorkerPoolConfig } from '@noemata/workers/worker_pool_types.ts';

/**
 * Default `max_young_generation_size_mb` of the server's SQL and telemetry
 * workers. A worker without a limit commits up to 128 MiB of new space under
 * load.
 */
const WORKER_YOUNG_GENERATION_SIZE_MB = 32;

/**
 * Server SQL runs inline by default. An enabled pool starts up to four threads
 * on demand and keeps them for five idle minutes.
 */
const SQL_KIND_DEFAULTS = {
  enabled: false,
  max_threads: 4,
  idle_timeout_ms: 5 * 60_000,
  max_young_generation_size_mb: WORKER_YOUNG_GENERATION_SIZE_MB,
};

/** The telemetry pool keeps one thread for record delivery. */
const TELEMETRY_KIND_DEFAULTS = {
  min_threads: 1,
  max_threads: 1,
  max_young_generation_size_mb: WORKER_YOUNG_GENERATION_SIZE_MB,
};

/** Minimum input cells for dispatch to an enabled server SQL pool. */
const SQL_INLINE_BELOW_CELLS = 0;

/**
 * The server's worker pools with authored kind fields over their defaults.
 * The global or server switch can disable every server pool.
 */
export function serverWorkerPoolConfig(workers: WorkersConfig): WorkerPoolConfig {
  const kinds = workers.server?.kinds;
  return {
    enabled: workers.enabled !== false && workers.server?.enabled !== false,
    kinds: {
      ...kinds,
      sql: withKindDefaults(SQL_KIND_DEFAULTS, kinds?.sql),
      telemetry: withKindDefaults(TELEMETRY_KIND_DEFAULTS, kinds?.telemetry),
    },
  };
}

/** The server's `inline_below_cells`: its own setting, else the global one, else the default. */
export function serverSQLInlineBelowCells(workers: WorkersConfig): number {
  return workers.server?.inline_below_cells ?? workers.inline_below_cells ?? SQL_INLINE_BELOW_CELLS;
}
