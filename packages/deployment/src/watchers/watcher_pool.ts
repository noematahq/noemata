import { WorkingDirectoryWatcher } from '@noemata/cwd/watcher';
import type { PathChangeSource } from '@noemata/cwd/file_layer/changes';
import { WatcherPoolDisposedError } from './watcher_pool_errors.ts';

/** A change source the pool can start and dispose — a {@link WorkingDirectoryWatcher}. */
export interface PooledWatcher extends PathChangeSource {
  start(): Promise<void>;
  dispose(): Promise<void>;
}

export type WatcherFactory = (cwd: string) => PooledWatcher;

interface PoolEntry {
  watcher: PooledWatcher;
  started: Promise<void>;
  refCount: number;
}

/**
 * Shares one filesystem watcher per watched root across all SSE connections.
 * The native watcher is expensive, so it is created lazily, reference-counted,
 * and disposed when the last subscriber releases it. {@link dispose} stops
 * every watcher of the pool.
 */
export class WatcherPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly factory: WatcherFactory;
  /** The watcher disposals that have not finished. None of them rejects. */
  private readonly disposals = new Set<Promise<void>>();
  private disposed = false;

  constructor(factory: WatcherFactory = (cwd) => new WorkingDirectoryWatcher(cwd)) {
    this.factory = factory;
  }

  /**
   * Get the (shared, started) watcher for `cwd`, incrementing its ref count.
   * Call `release` exactly once when done; the watcher is disposed when its last
   * holder releases. Rejects with {@link WatcherPoolDisposedError} when the
   * pool is disposed before the watcher has started.
   */
  async acquire(cwd: string): Promise<{ source: PathChangeSource; release: () => void }> {
    if (this.disposed) {
      throw new WatcherPoolDisposedError(cwd);
    }
    let entry = this.entries.get(cwd);
    if (!entry) {
      const watcher = this.factory(cwd);
      entry = { watcher, started: watcher.start(), refCount: 0 };
      this.entries.set(cwd, entry);
    }
    const acquired = entry;
    acquired.refCount += 1;
    try {
      await acquired.started;
    } catch (error) {
      acquired.refCount -= 1;
      // Evict the failed entry immediately so the next acquire creates a fresh
      // watcher and retries, rather than replaying the same rejected `started`.
      if (this.entries.get(cwd) === acquired) {
        this.entries.delete(cwd);
        this.track(acquired.watcher.dispose());
      }
      throw error;
    }
    if (this.disposed) {
      throw new WatcherPoolDisposedError(cwd);
    }
    let released = false;
    return {
      source: acquired.watcher,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.release(cwd, acquired);
      },
    };
  }

  /**
   * Disposes every watcher, including held ones. Resolves when all of them
   * have stopped. Later `acquire` calls reject.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    const entries = [...this.entries.values()];
    this.entries.clear();
    for (const { watcher, started } of entries) {
      // Waits for the start, which `dispose` does not cancel.
      this.track(
        started.then(
          () => watcher.dispose(),
          () => watcher.dispose(),
        ),
      );
    }
    await Promise.all(this.disposals);
  }

  private release(cwd: string, entry: PoolEntry): void {
    entry.refCount -= 1;
    if (entry.refCount <= 0 && this.entries.get(cwd) === entry) {
      this.entries.delete(cwd);
      this.track(entry.watcher.dispose());
    }
  }

  /** Adds `disposal` to {@link disposals} until it settles. */
  private track(disposal: Promise<void>): void {
    const tracked = disposal.catch(() => {});
    this.disposals.add(tracked);
    void tracked.then(() => this.disposals.delete(tracked));
  }
}
