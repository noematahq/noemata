import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { browserWorkerBackend } from '@noemata/workers/browser_worker_backend.ts';
import type { WorkerBackendBrowserOptions } from '@noemata/workers/worker_pool_backend.ts';
import { createClickHouseInMemoryRuntime } from '@noemata/clickhouse/shared/db/create_clickhouse_in_memory_runtime.ts';
import type { InMemoryRuntime } from '@noemata/frames/shared/db/in_memory_engine.ts';
import { browserWorkerPoolConfig } from '@noemata/app-config/browser_worker_pool_config.ts';
import { readBootstrapData } from '../bootstrap/read_bootstrap_data.ts';
import sqlWorkerURL from './sql_worker.ts?worker&url';

/** Keep SQL execution in the worker, including pure projections. */
const SQL_INLINE_BELOW_CELLS = 0;

/** The document's pool manager with the signal that ends it. */
let pool: {
  manager: WorkerPoolManager<WorkerBackendBrowserOptions>;
  lifetime: AbortSignal;
} | null = null;
let runtime: InMemoryRuntime | null = null;

/**
 * Creates one pool manager per document. BFCache suspension preserves the
 * manager, and document disposal aborts it.
 */
function browserWorkerPool() {
  if (pool !== null) {
    return pool;
  }
  const owner = new AbortController();
  pool = {
    manager: new WorkerPoolManager(browserWorkerPoolConfig(readBootstrapData().workers), {
      signal: owner.signal,
      backend: browserWorkerBackend,
      resources: () => null,
    }),
    lifetime: owner.signal,
  };
  const shutdown = (event: PageTransitionEvent) => {
    if (!event.persisted) {
      owner.abort();
      window.removeEventListener('pagehide', shutdown);
    }
  };
  window.addEventListener('pagehide', shutdown);
  import.meta.hot?.dispose(() => {
    owner.abort();
    window.removeEventListener('pagehide', shutdown);
  });
  return pool;
}

/**
 * Where the document's DB engine runs its in-memory work. `main.tsx` creates
 * it at startup, so its workers load while the app renders.
 */
export function getBrowserInMemoryRuntime(): InMemoryRuntime {
  if (runtime === null) {
    const { manager, lifetime } = browserWorkerPool();
    runtime = createClickHouseInMemoryRuntime(manager, {
      filename: new URL(sqlWorkerURL, window.location.href),
      inlineBelowCells: readBootstrapData().workers?.inline_below_cells ?? SQL_INLINE_BELOW_CELLS,
      arena: null,
      signal: lifetime,
    });
  }
  return runtime;
}
