import type {
  WorkerBackendBrowserOptions,
  WorkerBackendCommonOptions,
  WorkerBackendServerOptions,
} from './worker_pool_backend.ts';
import type { WorkerKindConfig, WorkerPoolConfig } from './worker_pool_types.ts';
import { WorkerPoolConfigError } from './worker_pool_error.ts';

/** A kind's authored fields and the pool options they resolve to. */
export interface ResolvedWorkerKind<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions,
> {
  settings: WorkerKindConfig<Options>;
  options: WorkerBackendCommonOptions & { enabled: boolean };
}

/**
 * `kind` under `config`, with the defaults every kind shares. Throws a
 * {@link WorkerPoolConfigError} naming the field under `path` when no pool
 * can run with the result.
 */
export function resolveWorkerKind<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions,
>(config: WorkerPoolConfig<Options>, kind: string, path: string): ResolvedWorkerKind<Options> {
  const settings: WorkerKindConfig<Options> = config.kinds[kind] ?? {};
  const where = `${path}.kinds.${kind}`;
  const counts = {
    min_threads: settings.min_threads ?? 0,
    max_threads: settings.max_threads ?? 2,
    max_queue: settings.max_queue ?? 64,
    idle_timeout_ms: settings.idle_timeout_ms ?? 30_000,
  };
  for (const [name, value] of Object.entries(counts)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new WorkerPoolConfigError(`${where}.${name} must be a non-negative integer: ${value}`);
    }
  }
  if (counts.max_threads === 0) {
    throw new WorkerPoolConfigError(`${where}.max_threads must be at least 1`);
  }
  if (counts.min_threads > counts.max_threads) {
    throw new WorkerPoolConfigError(
      `${where}.min_threads (${counts.min_threads}) exceeds max_threads (${counts.max_threads})`,
    );
  }
  const heapLimits = {
    max_old_generation_size_mb:
      'max_old_generation_size_mb' in settings ? settings.max_old_generation_size_mb : undefined,
    max_young_generation_size_mb:
      'max_young_generation_size_mb' in settings
        ? settings.max_young_generation_size_mb
        : undefined,
  };
  for (const [name, value] of Object.entries(heapLimits)) {
    if (
      value !== undefined &&
      (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    ) {
      throw new WorkerPoolConfigError(`${where}.${name} must be a positive integer`);
    }
  }
  return {
    settings,
    options: { enabled: config.enabled && settings.enabled !== false, ...counts },
  };
}

/** Validate each configured kind before the pool starts. */
export function validateWorkerPoolConfig<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions,
>(config: WorkerPoolConfig<Options>, path: string): void {
  for (const kind of Object.keys(config.kinds)) {
    resolveWorkerKind(config, kind, path);
  }
}
