import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { throwIfAborted } from '../../shared/coordination/coordinator.ts';
import { acquireLocalCoordinationLock } from './local_coordination_lock.ts';

/** Reserved directory for the coordinator's lock database and internal records. */
export const LOCAL_COORDINATION_INTERNAL = '.locks';

/** Runs one disk coordination operation under a cross-process SQLite write lock. */
export async function withLocalCoordinationDB<T>(
  directory: string,
  signal: AbortSignal | null,
  operation: (database: DatabaseSync) => Promise<T> | T,
): Promise<T> {
  throwIfAborted(signal);
  const resolved = resolve(directory);
  const release = await acquireLocalCoordinationLock(resolved, signal);
  try {
    return await transact(resolved, signal, operation);
  } finally {
    release();
  }
}

async function transact<T>(
  directory: string,
  signal: AbortSignal | null,
  operation: (database: DatabaseSync) => Promise<T> | T,
): Promise<T> {
  throwIfAborted(signal);
  const internal = join(directory, LOCAL_COORDINATION_INTERNAL);
  await mkdir(internal, { recursive: true });
  // Remote deployments do not load the experimental Node SQLite module.
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(join(internal, 'coordination.sqlite'));
  try {
    const vacuum = await withLockRetry(() => {
      database.exec(
        'PRAGMA busy_timeout = 0; PRAGMA cache_size = -128; PRAGMA mmap_size = 0; PRAGMA temp_store = FILE',
      );
      return database.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number };
    }, signal);
    if (vacuum.auto_vacuum === 0) {
      await withLockRetry(() => database.exec('PRAGMA auto_vacuum = FULL'), signal);
    }
    await withLockRetry(() => database.exec('BEGIN IMMEDIATE'), signal);
    try {
      throwIfAborted(signal);
      database.exec(
        'CREATE TABLE IF NOT EXISTS coordinator_values (key TEXT PRIMARY KEY, value TEXT NOT NULL, hash TEXT NOT NULL) STRICT',
      );
      const result = await operation(database);
      await withLockRetry(() => database.exec('COMMIT'), signal);
      return result;
    } catch (error) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // Closing the connection releases a transaction whose rollback failed.
      }
      throw error;
    }
  } finally {
    database.close();
  }
}

async function withLockRetry<T>(operation: () => T, signal: AbortSignal | null): Promise<T> {
  while (true) {
    throwIfAborted(signal);
    try {
      return operation();
    } catch (error) {
      if (!(error instanceof Error && 'errcode' in error && error.errcode === 5)) {
        throw error;
      }
      // Readers can also block COMMIT; retry the statement without repeating the operation.
      await setTimeout(10, undefined, { signal: signal ?? undefined });
    }
  }
}
