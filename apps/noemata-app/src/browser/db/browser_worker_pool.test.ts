import { expect, it, vi } from 'vitest';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { getBrowserInMemoryRuntime } from './browser_worker_pool.ts';

it('shares one runtime, preserves the pool through BFCache, and closes it on document disposal', async () => {
  const destroy = vi.spyOn(WorkerPoolManager.prototype, 'destroy');
  try {
    expect(getBrowserInMemoryRuntime()).toBe(getBrowserInMemoryRuntime());
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    expect(destroy).not.toHaveBeenCalled();
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    expect(destroy).toHaveBeenCalledTimes(1);
    await destroy.mock.results[0]!.value;
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    expect(destroy).toHaveBeenCalledTimes(1);
  } finally {
    destroy.mockRestore();
  }
});
