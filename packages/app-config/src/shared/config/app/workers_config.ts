import { ts } from '@noemata/tinyschema';
import type { WorkerKindConfig, WorkerPoolConfig } from '@noemata/workers/worker_pool_types.ts';
import type {
  WorkerBackendBrowserOptions,
  WorkerBackendServerOptions,
} from '@noemata/workers/worker_pool_backend.ts';

/** One platform's pools. */
export type WorkersPlatformConfig<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions =
    WorkerBackendServerOptions,
> = Partial<WorkerPoolConfig<Options>> & {
  /**
   * In-memory SQL below this input-cell count runs inline. Both platforms
   * default to 0: every plan, including pure projections, runs in a worker.
   * Worker submissions wait for capacity before encoding their inputs.
   */
  inline_below_cells?: number;
};

/** Authored server pools and independent browser pools; omitted fields use manager defaults. */
export interface WorkersConfig {
  enabled?: boolean;
  /** Both platforms' `inline_below_cells`, unless a platform sets its own. */
  inline_below_cells?: number;
  server?: WorkersPlatformConfig;
  /** Separate per-tab pools, on by default; a global `enabled: false` turns them off. */
  browser?: WorkersPlatformConfig<WorkerBackendBrowserOptions>;
}

const inlineBelowCells = ts.number({ minimum: 0, multipleOf: 1 });

const commonKindFields = {
  enabled: ts.boolean(),
  min_threads: ts.number({ minimum: 0, multipleOf: 1 }),
  max_threads: ts.number({ minimum: 1, multipleOf: 1 }),
  max_queue: ts.number({ minimum: 0, multipleOf: 1 }),
  idle_timeout_ms: ts.number({ minimum: 0, multipleOf: 1 }),
};
const workerKindConfigSchema = ts.exact<WorkerKindConfig>()(
  ts.object(
    {
      ...commonKindFields,
      max_old_generation_size_mb: ts.number({ minimum: 1, multipleOf: 1 }),
      max_young_generation_size_mb: ts.number({ minimum: 1, multipleOf: 1 }),
    },
    { additionalProperties: false },
  ),
);

/**
 * On by default. A global `enabled: false` turns every pool off; a platform's
 * own `enabled: false` turns off that platform's pools.
 */
export const workersConfigSchema = ts.exact<WorkersConfig>()(
  ts.object(
    {
      enabled: ts.boolean(),
      inline_below_cells: inlineBelowCells,
      server: ts.object(
        {
          enabled: ts.boolean(),
          inline_below_cells: inlineBelowCells,
          kinds: ts.object({}, { additionalProperties: workerKindConfigSchema }),
        },
        { additionalProperties: false },
      ),
      browser: ts.object(
        {
          enabled: ts.boolean(),
          inline_below_cells: inlineBelowCells,
          kinds: ts.object(
            {},
            { additionalProperties: ts.object(commonKindFields, { additionalProperties: false }) },
          ),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
);
