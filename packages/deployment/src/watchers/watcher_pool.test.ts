import { describe, it, expect } from 'vitest';
import { WatcherPool, type PooledWatcher } from './watcher_pool.ts';
import { WatcherPoolDisposedError } from './watcher_pool_errors.ts';

/** The promises that a {@link FakeWatcher}'s start and dispose wait for. */
interface FakeWatcherGates {
  start?: Promise<void>;
  dispose?: Promise<void>;
}

class FakeWatcher implements PooledWatcher {
  starts = 0;
  disposes = 0;
  private readonly listeners = new Set<(paths: readonly string[]) => void>();
  private readonly gates: FakeWatcherGates;

  constructor(gates: FakeWatcherGates = {}) {
    this.gates = gates;
  }

  async start(): Promise<void> {
    this.starts += 1;
    await this.gates.start;
  }

  async dispose(): Promise<void> {
    this.disposes += 1;
    await this.gates.dispose;
  }

  subscribe(listener: (paths: readonly string[]) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

function makePool(gates: FakeWatcherGates = {}) {
  const created: FakeWatcher[] = [];
  const pool = new WatcherPool((_cwd) => {
    const watcher = new FakeWatcher(gates);
    created.push(watcher);
    return watcher;
  });
  return { pool, created };
}

describe('WatcherPool', () => {
  it('shares one started watcher per cwd and disposes it on last release', async () => {
    const { pool, created } = makePool();

    const a = await pool.acquire('/ws');
    const b = await pool.acquire('/ws');

    expect(created).toHaveLength(1);
    expect(a.source).toBe(b.source);
    expect(created[0]!.starts).toBe(1);

    a.release();
    expect(created[0]!.disposes).toBe(0); // still held by b

    b.release();
    expect(created[0]!.disposes).toBe(1);
  });

  it('re-creates the watcher after it was fully released', async () => {
    const { pool, created } = makePool();

    (await pool.acquire('/ws')).release();
    await pool.acquire('/ws');

    expect(created).toHaveLength(2);
  });

  it('keys watchers by cwd', async () => {
    const { pool, created } = makePool();

    const a = await pool.acquire('/one');
    const b = await pool.acquire('/two');

    expect(created).toHaveLength(2);
    expect(a.source).not.toBe(b.source);
  });

  it('ignores a double release', async () => {
    const { pool, created } = makePool();

    const a = await pool.acquire('/ws');
    a.release();
    a.release();

    expect(created[0]!.disposes).toBe(1);
  });

  it('disposes held watchers and rejects later acquires', async () => {
    const { pool, created } = makePool();

    const held = await pool.acquire('/ws');
    await pool.dispose();
    held.release();

    expect(created.map((watcher) => watcher.disposes)).toEqual([1]);
    await expect(pool.acquire('/ws')).rejects.toBeInstanceOf(WatcherPoolDisposedError);
    expect(created).toHaveLength(1);
  });

  it('resolves dispose after the disposal of a released watcher finishes', async () => {
    const disposal = Promise.withResolvers<void>();
    const { pool } = makePool({ dispose: disposal.promise });

    (await pool.acquire('/ws')).release();
    let disposed = false;
    void pool.dispose().then(() => {
      disposed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(disposed).toBe(false);

    disposal.resolve();
    await expect.poll(() => disposed).toBe(true);
  });

  it('disposes a starting watcher after its start and rejects the acquire', async () => {
    const start = Promise.withResolvers<void>();
    const { pool, created } = makePool({ start: start.promise });

    const rejected = expect(pool.acquire('/ws')).rejects.toBeInstanceOf(WatcherPoolDisposedError);
    const disposing = pool.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(created.map((watcher) => watcher.disposes)).toEqual([0]);

    start.resolve();
    await Promise.all([disposing, rejected]);
    expect(created.map((watcher) => watcher.disposes)).toEqual([1]);
  });
});
