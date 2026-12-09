import type {
  WorkerBackendBrowserOptions,
  WorkerBackendServerOptions,
} from './worker_pool_backend.ts';
import type { WorkerKindConfig } from './worker_pool_types.ts';

/**
 * Merge a pool kind's authored fields over its defaults. When only
 * `max_threads` is authored below the default `min_threads`, lower the minimum
 * to match. Preserve an authored `min_threads` value.
 */
export function withKindDefaults<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions,
>(
  defaults: WorkerKindConfig<Options>,
  authored: WorkerKindConfig<Options> | undefined,
): WorkerKindConfig<Options> {
  const merged: WorkerKindConfig<Options> = { ...defaults, ...authored };
  if (
    authored?.min_threads === undefined &&
    merged.min_threads !== undefined &&
    merged.max_threads !== undefined
  ) {
    return { ...merged, min_threads: Math.min(merged.min_threads, merged.max_threads) };
  }
  return merged;
}
