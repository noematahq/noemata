import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import { sleep } from '../shared/abort.ts';
import { FileLockTimeoutError } from './file_lock_errors.ts';

/** How long {@link withFileLock} waits for another process's lock before failing. */
const LOCK_WAIT_MS = 2_000;
/** How often {@link withFileLock} tries the lock while another process holds it. */
const LOCK_RETRY_MS = 50;
/** The age after which a lock is left behind by a process that stopped. */
const STALE_LOCK_MS = 30_000;
/** Lock files hold only a token, readable by the owner. */
const LOCK_FILE_MODE = 0o600;

/**
 * Runs `work` while holding `<filePath>.lock`, which serializes writers of
 * `filePath` across processes on one host. The lock holds a token that only
 * its owner removes. Throws {@link FileLockTimeoutError} when another process
 * holds the lock for longer than {@link LOCK_WAIT_MS}. A lock older than
 * {@link STALE_LOCK_MS} is broken under a second lock, so two writers that
 * find the same stale lock cannot both take it.
 */
export async function withFileLock<T>(filePath: string, work: () => Promise<T>): Promise<T> {
  const lock = `${filePath}.lock`;
  const token = randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!(await createLock(lock, token))) {
    const stale = await staleLock(lock);
    if (stale !== null) {
      await breakStaleLock(lock, stale);
      continue;
    }
    if (Date.now() >= deadline) {
      throw new FileLockTimeoutError(filePath);
    }
    // The deadline bounds the wait; the callers have no lifetime to cancel it.
    await sleep(LOCK_RETRY_MS, null);
  }
  try {
    return await work();
  } finally {
    await removeLock(lock, token);
  }
}

/** Creates `lock` with `token`, or returns `false` when another writer holds it. */
async function createLock(lock: string, token: string): Promise<boolean> {
  try {
    await fsp.writeFile(lock, token, { encoding: 'utf-8', mode: LOCK_FILE_MODE, flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

/**
 * Identifies `lock` by inode, modification time, and token when it is older
 * than {@link STALE_LOCK_MS}; `null` when it is younger, and `''` when it was
 * removed since a failed create, so the caller can create it again.
 */
async function staleLock(lock: string): Promise<string | null> {
  try {
    const { ino, mtimeMs } = await fsp.stat(lock);
    if (Date.now() - mtimeMs <= STALE_LOCK_MS) {
      return null;
    }
    return `${ino}:${mtimeMs}:${await fsp.readFile(lock, 'utf-8')}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw error;
  }
}

/**
 * Removes `lock` when it is still the stale lock that `stale` identifies.
 * Breakers serialize on `<lock>.break`, so a breaker that comes second finds
 * the lock that the first one created and leaves it.
 */
async function breakStaleLock(lock: string, stale: string): Promise<void> {
  if (stale === '') {
    return;
  }
  const breaker = `${lock}.break`;
  const token = randomUUID();
  if (!(await createLock(breaker, token))) {
    // A breaker that stopped between creating and removing its lock leaves it behind.
    if ((await staleLock(breaker)) !== null) {
      await fsp.rm(breaker, { force: true });
    }
    return;
  }
  try {
    if ((await staleLock(lock)) === stale) {
      await fsp.rm(lock, { force: true });
    }
  } finally {
    await removeLock(breaker, token);
  }
}

/** Removes `lock` when it still holds `token`. */
async function removeLock(lock: string, token: string): Promise<void> {
  try {
    if ((await fsp.readFile(lock, 'utf-8')) === token) {
      await fsp.rm(lock, { force: true });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}
