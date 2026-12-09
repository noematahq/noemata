import { describe, expect, it } from 'vitest';
import { RevisionTableCache } from './revision_table_cache.ts';

/**
 * Reads answer `table@<read count>` after release. The cache records each read
 * as its table names joined by `+`, along with each error. Values remain cached
 * for `maxAgeMs`; failed reads are retried after `retryMs` times the consecutive
 * failure count.
 */
function cacheOver(maxAgeMs: number | null = null, retryMs = 5_000) {
  const clock = { now: 0 };
  const reads: string[] = [];
  const errors: string[] = [];
  const pending: { tables: readonly string[]; settle: (fail: boolean) => void }[] = [];
  const counts = new Map<string, number>();
  const cache = new RevisionTableCache<string>({
    read: (tables) => {
      const read = tables.join('+');
      reads.push(read);
      const answers = tables.map((table) => {
        const count = (counts.get(table) ?? 0) + 1;
        counts.set(table, count);
        return `${table}@${count}`;
      });
      return new Promise((resolve, reject) => {
        pending.push({
          tables,
          settle: (fail) => (fail ? reject(new Error(`${read} failed`)) : resolve(answers)),
        });
      });
    },
    onError: (tables, error) => errors.push(`${tables.join('+')}: ${(error as Error).message}`),
    maxAgeMs: () => maxAgeMs,
    retryAfterMs: (failures) => retryMs * failures,
    now: () => clock.now,
  });
  /** Lets every read the cache is about to issue start, and every settled read reach it. */
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** Settles every pending read, failing those that read a table of `failing`. */
  const release = async (failing: readonly string[] = []) => {
    await flush();
    for (const read of pending.splice(0)) {
      read.settle(read.tables.some((table) => failing.includes(table)));
    }
    await flush();
  };
  return { cache, reads, errors, release, clock };
}

describe('RevisionTableCache', () => {
  it('reads each table once per revision, and adopts the first revision without reading again', async () => {
    const { cache, reads, release } = cacheOver();
    const first = cache.prepare(['logs']);
    const second = cache.prepare(['logs']);
    await release();
    await Promise.all([first, second]);
    cache.setRevision('r1');
    cache.setRevision('r1');
    await cache.prepare(['logs']);
    expect({ reads, logs: cache.get('logs') }).toEqual({ reads: ['logs'], logs: 'logs@1' });
  });

  it('answers from the previous revision until every table has been read again', async () => {
    const { cache, reads, release } = cacheOver();
    const prepared = Promise.all([cache.prepare(['logs']), cache.prepare(['spans'])]);
    await release();
    await prepared;
    cache.setRevision('r1');
    cache.setRevision('r2');
    const during = { logs: cache.get('logs'), spans: cache.get('spans') };
    await release();
    expect({
      reads,
      during,
      after: { logs: cache.get('logs'), spans: cache.get('spans') },
    }).toEqual({
      reads: ['logs', 'spans', 'logs+spans'],
      during: { logs: 'logs@1', spans: 'spans@1' },
      after: { logs: 'logs@2', spans: 'spans@2' },
    });
  });

  it('reads the tables of one prepare in one call, and only those not read at the revision', async () => {
    const { cache, reads, release } = cacheOver();
    const first = cache.prepare(['logs', 'spans', 'logs']);
    const second = cache.prepare(['spans', 'metrics']);
    await release();
    await Promise.all([first, second]);
    expect({
      reads,
      values: ['logs', 'spans', 'metrics'].map((table) => cache.get(table)),
    }).toEqual({
      reads: ['logs+spans', 'metrics'],
      values: ['logs@1', 'spans@1', 'metrics@1'],
    });
  });

  it('keeps a failed table unknown until its retry delay or the next revision', async () => {
    const { cache, errors, release } = cacheOver();
    const prepared = cache.prepare(['logs']);
    await release(['logs']);
    await prepared;
    const failed = cache.get('logs');
    cache.setRevision('r1');
    cache.setRevision('r2');
    await release();
    expect({ errors, failed, after: cache.get('logs') }).toEqual({
      errors: ['logs: logs failed'],
      failed: undefined,
      after: 'logs@2',
    });
  });

  it('prepares a table at a revision still reading, once the revision has read the others', async () => {
    const { cache, reads, release } = cacheOver();
    const prepared = cache.prepare(['logs']);
    await release();
    await prepared;
    cache.setRevision('r1');
    cache.setRevision('r2');
    const spans = cache.prepare(['spans']);
    await release();
    await release();
    await spans;
    expect({ reads, logs: cache.get('logs'), spans: cache.get('spans') }).toEqual({
      reads: ['logs', 'logs', 'spans'],
      logs: 'logs@2',
      spans: 'spans@1',
    });
  });

  it('reads a value past its maximum age again in the background, and answers the old one until then', async () => {
    const { cache, reads, release, clock } = cacheOver(30_000);
    const prepared = cache.prepare(['logs']);
    await release();
    await prepared;
    clock.now = 10_000;
    const fresh = cache.get('logs');
    clock.now = 30_000;
    const stale = [cache.get('logs'), cache.get('logs')];
    await release();
    expect({ reads, fresh, stale, after: cache.get('logs') }).toEqual({
      reads: ['logs', 'logs'],
      fresh: 'logs@1',
      stale: ['logs@1', 'logs@1'],
      after: 'logs@2',
    });
  });

  it('waits the maximum age again after a failed re-read, answering the old value meanwhile', async () => {
    const { cache, reads, errors, release, clock } = cacheOver(30_000);
    const prepared = cache.prepare(['logs']);
    await release();
    await prepared;
    clock.now = 30_000;
    // Twelve lookups in a row, each after the previous re-read failed.
    const during: (string | undefined)[] = [];
    for (let i = 0; i < 12; i++) {
      during.push(cache.get('logs'));
      await release(['logs']);
    }
    clock.now = 60_000;
    cache.get('logs');
    await release();
    expect({
      reads,
      errors: errors.length,
      during: [...new Set(during)],
      after: cache.get('logs'),
    }).toEqual({
      reads: ['logs', 'logs', 'logs'],
      errors: 1,
      during: ['logs@1'],
      after: 'logs@3',
    });
  });

  it('retries a failed read in the background after the delay and answers no value until success', async () => {
    const { cache, reads, errors, release, clock } = cacheOver();
    const prepared = cache.prepare(['logs']);
    await release(['logs']);
    await prepared;
    clock.now = 4_999;
    const early = cache.get('logs');
    clock.now = 5_000;
    const retrying = [cache.get('logs'), cache.get('logs')];
    await release();
    expect({ reads, errors, early, retrying, after: cache.get('logs') }).toEqual({
      reads: ['logs', 'logs'],
      errors: ['logs: logs failed'],
      early: undefined,
      retrying: [undefined, undefined],
      after: 'logs@2',
    });
  });

  it('increases the retry delay with each consecutive failed read', async () => {
    const { cache, reads, errors, release, clock } = cacheOver();
    const prepared = cache.prepare(['logs', 'spans']);
    await release(['logs']);
    await prepared;
    // Asked for every second; each read fails until the clock reaches 30 seconds.
    const readAt: number[] = [];
    for (let nowMs = 1_000; nowMs <= 40_000; nowMs += 1_000) {
      clock.now = nowMs;
      const before = reads.length;
      cache.get('logs');
      cache.get('spans');
      if (reads.length > before) {
        readAt.push(nowMs);
      }
      await release(nowMs < 30_000 ? ['logs'] : []);
    }
    expect({ readAt, errors: errors.length, logs: cache.get('logs') }).toEqual({
      readAt: [5_000, 15_000, 30_000],
      errors: 3,
      logs: 'logs@4',
    });
  });
});
