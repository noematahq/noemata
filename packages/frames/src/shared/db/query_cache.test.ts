import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { QueryCache, type QueryCacheOutcome } from './query_cache.ts';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

interface Deferred {
  /** The internal signal the cache handed to this fetch. */
  signal: AbortSignal;
  resolve: (value: number) => void;
  reject: (error: unknown) => void;
}

/**
 * A controllable `fetch` that records each call and lets the test settle each
 * request manually. The helper captures the cache's internal abort signal so
 * tests can verify that the cache aborts after the last caller leaves.
 */
function harness() {
  const deferreds: Deferred[] = [];
  let calls = 0;
  const fetch = (signal: AbortSignal): Promise<number> => {
    calls += 1;
    return new Promise<number>((resolve, reject) => {
      deferreds.push({ signal, resolve, reject });
    });
  };
  return {
    fetch,
    calls: () => calls,
    latest: (): Deferred => deferreds[deferreds.length - 1]!,
  };
}

/**
 * Runs `run` with a clock the test advances. `lru-cache` reads
 * `performance.now` from `node:perf_hooks`, which fake timers do not replace.
 * The test mocks `performance.now` directly.
 */
async function withFakeClock(run: (advance: (ms: number) => void) => Promise<void>): Promise<void> {
  let now = 1000;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await run((ms) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    });
  } finally {
    vi.useRealTimers();
    clock.mockRestore();
  }
}

describe('QueryCache', () => {
  it('shares one in-flight call across concurrent identical requests', async () => {
    const cache = new QueryCache();
    const h = harness();
    const pA = cache.getOrFetch('SELECT 1', new AbortController().signal, h.fetch);
    const pB = cache.getOrFetch('SELECT 1', new AbortController().signal, h.fetch);

    expect(h.calls()).toBe(1);
    h.latest().resolve(42);
    expect(await pA).toBe(42);
    expect(await pB).toBe(42);
  });

  it('replay: false refuses a settled entry but still joins an in-flight call', async () => {
    const cache = new QueryCache();
    const h = harness();
    // In flight: a fresh-policy caller joins rather than double-executing.
    const pA = cache.getOrFetch('SELECT 1', new AbortController().signal, h.fetch);
    const outcomes: QueryCacheOutcome[] = [];
    const pB = cache.getOrFetch('SELECT 1', new AbortController().signal, h.fetch, {
      replay: false,
      onOutcome: (outcome) => outcomes.push(outcome),
    });
    expect(h.calls()).toBe(1);
    h.latest().resolve(1);
    expect(await pA).toBe(1);
    expect(await pB).toBe(1);

    // Settled: a fresh-policy caller re-executes (a recorded evaluation must
    // observe the database at evaluation time), and its entry replaces the
    // old one, so a later replay-policy caller replays the NEW result.
    const pC = cache.getOrFetch('SELECT 1', new AbortController().signal, h.fetch, {
      replay: false,
      onOutcome: (outcome) => outcomes.push(outcome),
    });
    expect(h.calls()).toBe(2);
    h.latest().resolve(2);
    expect(await pC).toBe(2);
    expect(await cache.getOrFetch('SELECT 1', new AbortController().signal, h.fetch)).toBe(2);
    expect(h.calls()).toBe(2);
    expect(outcomes).toEqual(['shared', 'miss']);
  });

  it('keys on the key alone: signals do not separate calls, keys do', async () => {
    const cache = new QueryCache();
    const h = harness();
    const live = new AbortController().signal;
    // Same key, different signals → one call.
    cache.getOrFetch('SELECT same', new AbortController().signal, h.fetch);
    cache.getOrFetch('SELECT same', new AbortController().signal, h.fetch);
    expect(h.calls()).toBe(1);
    // Distinct keys → distinct entries.
    cache.getOrFetch('SELECT same {a:1}', live, h.fetch);
    cache.getOrFetch('SELECT same json', live, h.fetch);
    expect(h.calls()).toBe(3);
  });

  it('keeps the shared call alive when one of several callers aborts', async () => {
    const cache = new QueryCache();
    const h = harness();
    const a = new AbortController();
    const b = new AbortController();
    const pA = cache.getOrFetch('SELECT 2', a.signal, h.fetch);
    const pB = cache.getOrFetch('SELECT 2', b.signal, h.fetch);
    const internal = h.latest().signal;

    a.abort();
    await expect(pA).rejects.toThrow();
    expect(internal.aborted).toBe(false);

    h.latest().resolve(7);
    expect(await pB).toBe(7);
  });

  it('aborts the underlying request once the last caller leaves', async () => {
    const cache = new QueryCache();
    const h = harness();
    const a = new AbortController();
    const b = new AbortController();
    const pA = cache.getOrFetch('SELECT 3', a.signal, h.fetch);
    const pB = cache.getOrFetch('SELECT 3', b.signal, h.fetch);
    const internal = h.latest().signal;

    a.abort();
    b.abort();

    expect(internal.aborted).toBe(true);
    await expect(pA).rejects.toThrow();
    await expect(pB).rejects.toThrow();
  });

  it('starts a new execution after every caller abandoned the previous one', async () => {
    const cache = new QueryCache();
    const h = harness();
    const outcomes: QueryCacheOutcome[] = [];
    const a = new AbortController();
    const abandoned = cache.getOrFetch('SELECT 9', a.signal, h.fetch, {
      onOutcome: (outcome) => outcomes.push(outcome),
    });
    const first = h.latest();
    a.abort();
    await expect(abandoned).rejects.toThrow();

    const retried = cache.getOrFetch('SELECT 9', new AbortController().signal, h.fetch, {
      onOutcome: (outcome) => outcomes.push(outcome),
    });
    // The abandoned execution resolves after its abort. No caller waits for
    // the execution, and the cache does not retain its result.
    first.resolve(1);
    h.latest().resolve(2);
    expect(await retried).toBe(2);
    expect(await cache.getOrFetch('SELECT 9', new AbortController().signal, h.fetch)).toBe(2);
    expect({ outcomes, calls: h.calls() }).toEqual({ outcomes: ['miss', 'miss'], calls: 2 });
  });

  it('retains the result so later identical requests hit the cache', async () => {
    const cache = new QueryCache();
    const h = harness();
    const p1 = cache.getOrFetch('SELECT 4', new AbortController().signal, h.fetch);
    h.latest().resolve(99);
    expect(await p1).toBe(99);

    const p2 = cache.getOrFetch('SELECT 4', new AbortController().signal, h.fetch);
    expect(await p2).toBe(99);
    expect(h.calls()).toBe(1);
  });

  it('re-runs the request after an error (does not latch failures)', async () => {
    const cache = new QueryCache();
    const h = harness();
    const p1 = cache.getOrFetch('SELECT 5', new AbortController().signal, h.fetch);
    h.latest().reject(new Error('boom'));
    await expect(p1).rejects.toThrow('boom');

    const p2 = cache.getOrFetch('SELECT 5', new AbortController().signal, h.fetch);
    expect(h.calls()).toBe(2);
    h.latest().resolve(5);
    expect(await p2).toBe(5);
  });

  it('separates the execution from the reads that rode along on it', async () => {
    // The accounting the run report and the waterfall are built on: exactly one
    // of these three ran a query, so exactly one may be charged for it.
    const cache = new QueryCache();
    const h = harness();
    const outcomes: QueryCacheOutcome[] = [];
    const read = (): Promise<number> =>
      cache.getOrFetch('SELECT 6', new AbortController().signal, h.fetch, {
        onOutcome: (outcome) => outcomes.push(outcome),
      });

    const executing = read();
    const joined = read();
    expect(outcomes).toEqual(['miss', 'shared']);

    h.latest().resolve(1);
    await Promise.all([executing, joined]);

    // A caller arriving after the execution completed replays the retained result.
    await read();
    expect(outcomes).toEqual(['miss', 'shared', 'hit']);
    expect(h.calls()).toBe(1);
  });

  it('reports a retry after a failure as a miss', async () => {
    const cache = new QueryCache();
    const h = harness();
    const outcomes: QueryCacheOutcome[] = [];
    const read = (): Promise<number> =>
      cache.getOrFetch('SELECT 8', new AbortController().signal, h.fetch, {
        onOutcome: (outcome) => outcomes.push(outcome),
      });

    const failed = read();
    h.latest().reject(new Error('boom'));
    await expect(failed).rejects.toThrow('boom');

    const retried = read();
    h.latest().resolve(3);
    expect(await retried).toBe(3);
    expect({ outcomes, calls: h.calls() }).toEqual({ outcomes: ['miss', 'miss'], calls: 2 });
  });

  it('rejects an already-aborted caller without joining or reporting', async () => {
    // The aborted caller never reached the cache, so no outcome should be reported.
    const cache = new QueryCache();
    const h = harness();
    const outcomes: QueryCacheOutcome[] = [];
    const ac = new AbortController();
    ac.abort();
    await expect(
      cache.getOrFetch('SELECT 7', ac.signal, h.fetch, {
        onOutcome: (outcome) => outcomes.push(outcome),
      }),
    ).rejects.toThrow();
    expect({ outcomes, calls: h.calls() }).toEqual({ outcomes: [], calls: 0 });
  });

  it('respects max entries, refetching an evicted query', async () => {
    const cache = new QueryCache({ max: 2 });
    const h = harness();
    const live = new AbortController().signal;
    for (const sql of ['A', 'B', 'C']) {
      const p = cache.getOrFetch(sql, live, h.fetch);
      h.latest().resolve(1);
      await p;
    }
    expect(h.calls()).toBe(3);

    // 'A' was evicted (max 2) → fetching it again triggers a fresh call.
    const pA = cache.getOrFetch('A', live, h.fetch);
    h.latest().resolve(1);
    await pA;
    expect(h.calls()).toBe(4);
  });

  it('rejects every caller when the fetch throws synchronously', async () => {
    const cache = new QueryCache();
    const failing = (): Promise<number> => {
      throw new Error('boom');
    };
    await expect(
      cache.getOrFetch('SELECT 10', new AbortController().signal, failing),
    ).rejects.toThrow('boom');
  });

  it('does not retain a result that no caller of its execution would replay', async () => {
    const cache = new QueryCache();
    const h = harness();
    const outcomes: QueryCacheOutcome[] = [];
    const read = (replay: boolean): Promise<number> =>
      cache.getOrFetch('SELECT 11', new AbortController().signal, h.fetch, {
        replay,
        onOutcome: (outcome) => outcomes.push(outcome),
      });

    const fresh = read(false);
    h.latest().resolve(1);
    expect(await fresh).toBe(1);

    const replaying = read(true);
    h.latest().resolve(2);
    expect(await replaying).toBe(2);
    expect(await read(true)).toBe(2);
    expect({ outcomes, calls: h.calls() }).toEqual({
      outcomes: ['miss', 'miss', 'hit'],
      calls: 2,
    });
  });

  it('joins a refresh in flight when an older result is retained', async () => {
    const cache = new QueryCache();
    const h = harness();
    const outcomes: QueryCacheOutcome[] = [];
    const read = (replay: boolean): Promise<number> =>
      cache.getOrFetch('SELECT 16', new AbortController().signal, h.fetch, {
        replay,
        onOutcome: (outcome) => outcomes.push(outcome),
      });

    const retained = read(true);
    h.latest().resolve(1);
    await retained;

    const refresh = read(false);
    const duringRefresh = read(true);
    h.latest().resolve(2);
    const results = await Promise.all([refresh, duringRefresh]);
    expect({ results, afterRefresh: await read(true), outcomes, calls: h.calls() }).toEqual({
      results: [2, 2],
      afterRefresh: 2,
      outcomes: ['miss', 'miss', 'shared', 'hit'],
      calls: 2,
    });
  });

  it('replays the retained result after a refresh fails', async () => {
    const cache = new QueryCache();
    const h = harness();
    const read = (replay: boolean): Promise<number> =>
      cache.getOrFetch('SELECT 17', new AbortController().signal, h.fetch, { replay });

    const retained = read(true);
    h.latest().resolve(1);
    await retained;

    const refresh = read(false);
    h.latest().reject(new Error('boom'));
    await expect(refresh).rejects.toThrow('boom');
    expect({ replayed: await read(true), calls: h.calls() }).toEqual({ replayed: 1, calls: 2 });
  });

  it('releases a caller that aborts while other callers still wait', async () => {
    const cache = new QueryCache();
    const h = harness();
    const waiting = cache.getOrFetch('SELECT 18', new AbortController().signal, h.fetch);
    const abandonedCall = async () => {
      const controller = new AbortController();
      const abandoned = cache.getOrFetch('SELECT 18', controller.signal, h.fetch);
      controller.abort();
      // `expect(…).rejects` would hold the abort reason, whose stack frames
      // reference the controller.
      const rejected = await abandoned.then(
        () => false,
        () => true,
      );
      return { rejected, signal: new WeakRef(controller.signal) };
    };
    const { rejected, signal } = await abandonedCall();
    // A `WeakRef` keeps its target alive until the job that created it ends.
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();

    // The execution is still running for the caller that did not abort.
    expect({ rejected, collected: signal.deref() === undefined, calls: h.calls() }).toEqual({
      rejected: true,
      collected: true,
      calls: 1,
    });
    h.latest().resolve(1);
    expect(await waiting).toBe(1);
  });

  it('releases the fetch closure and its caller once the execution settles', async () => {
    const cache = new QueryCache();
    // What the engine's fetch closes over: the caller's options with its
    // signal, which the caller aborts when its own work ends.
    const settledCall = async (): Promise<WeakRef<object>> => {
      const controller = new AbortController();
      const caller = { signal: controller.signal, rows: 3 };
      await cache.getOrFetch('SELECT 12', caller.signal, () => Promise.resolve(caller.rows));
      controller.abort();
      return new WeakRef(caller);
    };
    const caller = await settledCall();
    // A `WeakRef` keeps its target alive until the job that created it ends.
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();

    expect(caller.deref()).toBeUndefined();
    const replayed = await cache.getOrFetch('SELECT 12', new AbortController().signal, () =>
      Promise.resolve(0),
    );
    expect(replayed).toBe(3);
  });

  describe('expiry', () => {
    it('replays a result until ttl has passed since its execution started', async () => {
      await withFakeClock(async (advance) => {
        const cache = new QueryCache({ ttl: 1000 });
        const h = harness();
        const live = new AbortController().signal;
        const executing = cache.getOrFetch('SELECT 13', live, h.fetch);
        // The execution takes 400 ms of the 1000 ms.
        advance(400);
        h.latest().resolve(1);
        await executing;

        advance(600);
        await cache.getOrFetch('SELECT 13', live, h.fetch);
        const early = h.calls();
        advance(1);
        void cache.getOrFetch('SELECT 13', live, h.fetch);
        expect({ early, late: h.calls() }).toEqual({ early: 1, late: 2 });
      });
    });

    it('drops an expired result without a later read of its key', async () => {
      await withFakeClock(async (advance) => {
        const cache = new QueryCache({ ttl: 1000 });
        const settledCall = async (): Promise<WeakRef<object>> => {
          const result = { rows: 3 };
          await cache.getOrFetch('SELECT 14', new AbortController().signal, () =>
            Promise.resolve(result),
          );
          return new WeakRef(result);
        };
        const collected = async (): Promise<boolean> => {
          // A `WeakRef` keeps its target alive until the job that read it ends.
          await new Promise((resolve) => setImmediate(resolve));
          collectGarbage();
          return result.deref() === undefined;
        };
        const result = await settledCall();
        const beforeExpiry = await collected();
        advance(1001);
        expect({ beforeExpiry, afterExpiry: await collected() }).toEqual({
          beforeExpiry: false,
          afterExpiry: true,
        });
      });
    });

    it('does not join an execution that started more than ttl ago', async () => {
      await withFakeClock(async (advance) => {
        const cache = new QueryCache({ ttl: 1000 });
        const h = harness();
        const outcomes: QueryCacheOutcome[] = [];
        const read = (): Promise<number> =>
          cache.getOrFetch('SELECT 15', new AbortController().signal, h.fetch, {
            onOutcome: (outcome) => outcomes.push(outcome),
          });

        const slow = read();
        const first = h.latest();
        advance(1000);
        const joined = read();
        advance(1);
        const late = read();
        first.resolve(1);
        h.latest().resolve(2);

        expect({ results: await Promise.all([slow, joined, late]), outcomes }).toEqual({
          results: [1, 1, 2],
          outcomes: ['miss', 'shared', 'miss'],
        });
        // The first execution finished past its ttl, so the second one's
        // result is the retained one.
        expect(await read()).toBe(2);
      });
    });
  });

  describe('byte budget', () => {
    const sized = (options: { maxBytes?: number; maxResultBytes?: number }) => {
      const cache = new QueryCache({ ...options, sizeOf: (value) => value as number });
      let calls = 0;
      const read = (key: string, bytes: number): Promise<number> =>
        cache.getOrFetch(key, new AbortController().signal, () => {
          calls += 1;
          return Promise.resolve(bytes);
        });
      return { read, calls: () => calls };
    };

    it('does not retain a result larger than maxResultBytes', async () => {
      const { read, calls } = sized({ maxResultBytes: 100 });
      await read('small', 100);
      await read('small', 100);
      await read('large', 101);
      await read('large', 101);
      expect(calls()).toBe(3);
    });

    it('evicts the least recently used results once retained bytes exceed maxBytes', async () => {
      const { read, calls } = sized({ maxBytes: 250 });
      await read('A', 100);
      await read('B', 100);
      // Reading 'A' makes 'B' the least recently used.
      await read('A', 100);
      await read('C', 100);
      const filled = calls();
      await read('A', 100);
      await read('C', 100);
      const kept = calls();
      await read('B', 100);
      expect({ filled, kept, refetched: calls() }).toEqual({ filled: 3, kept: 3, refetched: 4 });
    });
  });

  describe('observer', () => {
    const observed = (options: { max?: number; maxResultBytes?: number; ttl?: number }) => {
      const events: string[] = [];
      const cache = new QueryCache({
        ...options,
        sizeOf: (value) => value as number,
        observer: {
          retained: (bytes) => events.push(`retained ${bytes}`),
          dropped: (bytes, reason) => events.push(`dropped ${bytes} ${reason}`),
          refused: (bytes) => events.push(`refused ${bytes}`),
        },
      });
      const read = (key: string, bytes: number, replay = true): Promise<number> =>
        cache.getOrFetch(key, new AbortController().signal, () => Promise.resolve(bytes), {
          replay,
        });
      return { events, read };
    };

    it('reports each result the cache retains, evicts, replaces, and refuses', async () => {
      const { events, read } = observed({ max: 2, maxResultBytes: 100 });
      await read('A', 10);
      await read('B', 20);
      // The entry budget evicts 'A'.
      await read('C', 30);
      // A call that does not replay replaces the retained result of 'B'.
      await read('B', 25, false);
      await read('D', 101);
      expect(events).toEqual([
        'retained 10',
        'retained 20',
        'dropped 10 capacity',
        'retained 30',
        'dropped 20 replaced',
        'retained 25',
        'refused 101',
      ]);
    });

    it('reports a result that expires', async () => {
      await withFakeClock(async (advance) => {
        const { events, read } = observed({ ttl: 1000 });
        await read('A', 10);
        advance(1001);
        expect(events).toEqual(['retained 10', 'dropped 10 expired']);
      });
    });
  });
});
