/** Raised by `WatcherPool.acquire` after the pool was disposed. */
export class WatcherPoolDisposedError extends Error {
  readonly cwd: string;

  constructor(cwd: string) {
    super(`No watcher starts for ${cwd}, because the watcher pool was disposed`);
    this.name = 'WatcherPoolDisposedError';
    this.cwd = cwd;
  }

  static is(error: unknown): error is WatcherPoolDisposedError {
    return error instanceof WatcherPoolDisposedError;
  }
}
