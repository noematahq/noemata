import { SpanKind } from '@opentelemetry/api';
import { isQueued, type DBWork } from '@noemata/std/db_work.ts';
import { abortError } from '@noemata/std/abort.ts';
import {
  addSpanAttributes,
  getMeter,
  withActiveSpan,
  METER_SCOPE_DB,
  METRIC_DB_CLIENT_QUEUE_DURATION,
  METRIC_DB_CLIENT_QUEUE_PENDING,
  METRIC_DB_CLIENT_REQUESTS_IN_FLIGHT,
} from '@noemata/telemetry';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_DB_QUEUE_DEPTH,
  ATTR_NOEMATA_DB_QUEUE_WAIT,
  DB_SYSTEM_CLICKHOUSE,
  workAttributes,
} from '@noemata/telemetry/semconv';

const queueMeter = getMeter(METER_SCOPE_DB);
const queueDuration = queueMeter.histogram(METRIC_DB_CLIENT_QUEUE_DURATION, {
  description: 'Time a database request waited for a concurrency permit',
  unit: 's',
});
const queuePending = queueMeter.upDownCounter(METRIC_DB_CLIENT_QUEUE_PENDING, {
  description: 'Database requests waiting for a concurrency permit',
  unit: '{request}',
});
const requestsInFlight = queueMeter.upDownCounter(METRIC_DB_CLIENT_REQUESTS_IN_FLIGHT, {
  description: 'Database requests holding a concurrency permit',
  unit: '{request}',
});

/** Limits concurrent database requests and admits queued requests in FIFO order. */
export interface RequestLimiter {
  /**
   * Runs `dispatch` with a permit and releases the permit when the promise settles.
   *
   * `signal` must match the dispatch lifetime. For cached requests, use the
   * cache entry's signal. Cancellation removes abandoned work from the queue.
   */
  run<T>(
    dispatch: () => Promise<T>,
    options: { signal: AbortSignal | null; work: DBWork },
  ): Promise<T>;

  /**
   * Acquires a permit and returns its release callback for work that outlives
   * the promise that starts it, such as a relayed response body.
   *
   * **The caller owns the release and must call it on every path.** Use
   * {@link run} when work ends with a promise. Otherwise, release the permit
   * when the work ends.
   * Releasing twice is harmless.
   */
  acquire(options: { signal: AbortSignal | null; work: DBWork }): Promise<() => void>;
}

/** Creates a limiter for `maxConcurrent` requests and records queue telemetry. */
export function createRequestLimiter(maxConcurrent: number): RequestLimiter {
  if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError(`A ClickHouse connection limit must be at least 1, got ${maxConcurrent}`);
  }
  const limit = Math.floor(maxConcurrent);

  const attributes = { [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE };

  /** Permits handed out — requests in flight, plus those admitted-but-not-yet-resumed. */
  let active = 0;
  /** Parked requests, each its own resume callback, in arrival order. */
  const waiting: Array<() => void> = [];

  /**
   * Take `admit` out of the queue, reporting whether it was still parked there.
   * The single exit from `waiting`, so the pending count moves exactly once per
   * waiter however it leaves — admitted or aborted.
   */
  function dequeue(admit: () => void): boolean {
    const index = waiting.indexOf(admit);
    if (index === -1) {
      return false;
    }
    waiting.splice(index, 1);
    queuePending.add(-1, attributes);
    return true;
  }

  /**
   * Hand the permit to the head of the queue rather than decrementing and
   * letting the next `run` race for it: `active` stays claimed across the
   * handoff, so a caller arriving in that window queues behind the waiter
   * instead of overtaking it.
   */
  function release(): void {
    // The departing holder always leaves the in-flight count, even on a handoff:
    // the waiter's own resumption adds itself back. Skipping it here would net
    // +1 per handoff and the gauge would climb without bound under contention.
    requestsInFlight.add(-1, attributes);
    const next = waiting[0];
    if (!next) {
      active -= 1;
      return;
    }
    dequeue(next);
    next();
  }

  /** Park until a permit frees up, or reject if `signal` aborts first. */
  function enqueue(signal: AbortSignal | null): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        if (dequeue(admit)) {
          reject(abortError());
        }
      };
      const admit = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      waiting.push(admit);
      queuePending.add(1, attributes);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** One permit's release, idempotent so a caller can wire it to several ends. */
  function releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      release();
    };
  }

  async function acquire(options: {
    signal: AbortSignal | null;
    work: DBWork;
  }): Promise<() => void> {
    // An abort that already fired dispatches no event, so a waiter parked for a
    // gone caller would hold its place in line until a permit freed and then
    // spend it on a request nobody wants. Reject before taking anything.
    if (options.signal?.aborted) {
      throw abortError();
    }
    if (!isQueued(options.work.kind)) {
      return NO_PERMIT;
    }

    if (active < limit) {
      // Uncontended: no wait to attribute, so no queue span and no attribute —
      // a request that never queued should look exactly like one under an
      // unconfigured limiter.
      active += 1;
      requestsInFlight.add(1, attributes);
      queueDuration.record(0, attributes);
      return releaseOnce();
    }

    const depth = waiting.length;
    const startedAt = performance.now();
    // Its own span so the wait shows up as a segment in the waterfall ahead of
    // the database call, rather than silently inflating it.
    await withActiveSpan(
      'noemata.db.queue',
      {
        scope: METER_SCOPE_DB,
        kind: SpanKind.INTERNAL,
        attributes: {
          [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE,
          [ATTR_NOEMATA_DB_QUEUE_DEPTH]: depth,
          ...workAttributes(options.work),
        },
      },
      () => enqueue(options.signal),
    );
    const waited = (performance.now() - startedAt) / 1000;
    queueDuration.record(waited, attributes);
    // The queue span has ended, so this lands on the operation span that owns
    // the dispatch — where the total duration it must be subtracted from is.
    addSpanAttributes({
      [ATTR_NOEMATA_DB_QUEUE_WAIT]: waited,
      [ATTR_NOEMATA_DB_QUEUE_DEPTH]: depth,
    });

    requestsInFlight.add(1, attributes);
    return releaseOnce();
  }

  return {
    acquire,
    async run<T>(
      dispatch: () => Promise<T>,
      options: { signal: AbortSignal | null; work: DBWork },
    ): Promise<T> {
      const releasePermit = await acquire(options);
      try {
        return await dispatch();
      } finally {
        releasePermit();
      }
    },
  };
}

/** An exempt request holds nothing, so its release has nothing to give back. */
const NO_PERMIT = (): void => {};

/**
 * Run `send` under `limiter`, or straight away when there is none — the shape
 * every governed path shares, since an unconfigured budget is `undefined` rather
 * than an unlimited limiter.
 */
export function governed<T>(
  limiter: RequestLimiter | undefined,
  send: () => Promise<T>,
  options: { signal: AbortSignal | null; work: DBWork },
): Promise<T> {
  return limiter ? limiter.run(send, options) : send();
}
