import { expectTypeOf, test } from 'vitest';
import { browserWorkerBackend } from './browser_worker_backend.ts';
import { nativeWorkerBackend } from './native_worker_backend.ts';
import { WorkerPoolManager } from './worker_pool_manager.ts';
import type {
  WorkerBackendBrowserOptions,
  WorkerBackendServerOptions,
  WorkerPoolBackend,
} from './worker_pool_backend.ts';

test('infers platform options from the backend', () => {
  expectTypeOf(browserWorkerBackend).toEqualTypeOf<
    WorkerPoolBackend<WorkerBackendBrowserOptions>
  >();
  expectTypeOf(nativeWorkerBackend).toEqualTypeOf<WorkerPoolBackend<WorkerBackendServerOptions>>();
  const signal = AbortSignal.abort();
  const browser = new WorkerPoolManager(
    { enabled: true, kinds: { sql: { max_threads: 2 } } },
    { backend: browserWorkerBackend, signal, resources: () => null },
  );
  expectTypeOf(browser).toEqualTypeOf<WorkerPoolManager<WorkerBackendBrowserOptions>>();
  new WorkerPoolManager(
    {
      enabled: true,
      kinds: {
        sql: {
          // @ts-expect-error Browser workers do not expose Node heap limits.
          max_old_generation_size_mb: 64,
        },
      },
    },
    { backend: browserWorkerBackend, signal, resources: () => null },
  );
  new WorkerPoolManager(
    {
      enabled: true,
      kinds: {
        sql: {
          // @ts-expect-error Browser workers do not expose Node heap limits.
          max_young_generation_size_mb: 16,
        },
      },
    },
    { backend: browserWorkerBackend, signal, resources: () => null },
  );
  new WorkerPoolManager(
    {
      enabled: true,
      kinds: { sql: { max_old_generation_size_mb: 64, max_young_generation_size_mb: 16 } },
    },
    { backend: nativeWorkerBackend, signal, resources: () => null },
  );
});
