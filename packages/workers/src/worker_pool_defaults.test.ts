import { expect, it, vi } from 'vitest';
import { browserWorkerBackend } from './browser_worker_backend.ts';
import { nativeWorkerBackend } from './native_worker_backend.ts';
import { WorkerPoolManager } from './worker_pool_manager.ts';
import { FakeWorker } from './testing/fake_browser_worker.ts';
import { identifyTask } from './testing/identify_task.ts';

it.each(['server', 'browser'] as const)('defaults to two %s workers', async (platform) => {
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.instances = [];
  const owner = new AbortController();
  const manager = new WorkerPoolManager(
    { enabled: true, kinds: {} },
    {
      signal: owner.signal,
      backend: platform === 'server' ? nativeWorkerBackend : browserWorkerBackend,
      resources: () => null,
    },
  );
  try {
    const task = manager.register('sql', {
      filename: new URL('./testing/task.ts', import.meta.url),
      name: 'identify',
      inline: identifyTask,
      encode: (value: { delay: number }) => ({ value, transferList: [], release: null }),
      decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
      dispatch: null,
      discard: () => {},
    });
    const pending = [
      task.run({ delay: 100 }, { signal: owner.signal }),
      task.run({ delay: 100 }, { signal: owner.signal }),
    ];
    if (platform === 'browser') {
      await Promise.resolve();
      await Promise.resolve();
      expect(FakeWorker.instances).toHaveLength(2);
      FakeWorker.instances.forEach((worker) => worker.ready());
      FakeWorker.instances.forEach((worker) => worker.finish());
    }
    const results = await Promise.all(pending);
    if (platform === 'server') {
      expect(new Set(results.map((result) => result.threadId)).size).toBe(2);
    }
  } finally {
    owner.abort();
    await manager.destroy();
    vi.unstubAllGlobals();
  }
});
