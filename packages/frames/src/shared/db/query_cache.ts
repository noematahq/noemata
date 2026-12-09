import { LRUCache } from 'lru-cache';
import type { DBCacheEvictionReason, DBCacheState } from '@noemata/telemetry/semconv';

const DEFAULT_MAX_RESULTS = 100;
const DEFAULT_TTL_MS = 30_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_RESULT_BYTES = 8 * 1024 * 1024;

export interface QueryCacheOptions {
  /** Maximum number of retained results. Default: 100. */
  max?: number;
  /**
   * How long an execution answers later identical calls, in milliseconds from
   * its start. Default: 30 000.
   */
  ttl?: number;
  /** Byte budget across all retained results. Default: 64 MiB. */
  maxBytes?: number;
  /** A larger result is returned to its callers and not retained. Default: 8 MiB. */
  maxResultBytes?: number;
  /** Bytes a result holds. Without it only {@link max} bounds the retained results. */
  sizeOf?: (value: unknown) => number;
  /** Receives every change to the retained results, for telemetry. */
  observer?: QueryCacheObserver;
}

/** Receives the changes to a {@link QueryCache}'s retained results. */
export interface QueryCacheObserver {
  /** The cache retained a result of `bytes`. */
  retained(bytes: number): void;
  /** The cache dropped a retained result of `bytes`. */
  dropped(bytes: number, reason: Exclude<DBCacheEvictionReason, 'oversized'>): void;
  /** A result of `bytes` exceeded `maxResultBytes` and was not retained. */
  refused(bytes: number): void;
}

/**
 * How one {@link QueryCache.getOrFetch} call was served.
 *
 * `miss` is the outcome for the call that started the query. The call that
 * joined that execution reports `shared`, and the call that replayed its
 * completed result reports `hit`. Both waited on another call's work and cost
 * the database nothing. These outcomes distinguish a new execution, a shared
 * execution and a replayed result.
 */
export type QueryCacheOutcome = Extract<DBCacheState, 'miss' | 'shared' | 'hit'>;

/** Per-call options for {@link QueryCache.getOrFetch}. */
export interface QueryCacheCallOptions {
  /**
   * Invoked synchronously with how this call was served — the accounting
   * boundary that tells a read which ran a query from one that rode along.
   */
  onOutcome?: (outcome: QueryCacheOutcome) => void;
  /**
   * `false` refuses a retained result: the call joins the execution in flight
   * or starts one. Its result is retained only when a replaying caller joined
   * the same execution or an older result is retained under the key, which the
   * new result then replaces. Joining an execution in flight is unaffected —
   * sharing concurrent identical work is always sound; replaying finished work
   * is the policy choice (see `DB_QUERY_KIND_RESULT_REUSE`). Defaults to `true`.
   */
  replay?: boolean;
}

/** One caller waiting on a {@link Flight}. */
interface Waiter {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  /** Removes this caller's abort listener from its signal. */
  stopListening: () => void;
}

/** One execution in flight, shared by every caller that joined it. */
interface Flight {
  /** Aborts the fetch once the last waiting caller has left. */
  controller: AbortController;
  /** Callers still waiting on the fetch. A caller that aborts is removed. */
  waiters: Set<Waiter>;
  /** `performance.now()` when the fetch started. */
  startedAt: number;
  /** True once a caller that replays results has joined. */
  retain: boolean;
}

/**
 * Shares query executions between identical calls, keyed by the caller.
 *
 * Concurrent calls under one key wait on a single execution. If a caller's
 * `signal` fires, the caller leaves the execution. The cache aborts the
 * request when no callers remain. The execution releases an abandoning
 * caller's signal when that caller leaves.
 *
 * The cache retains a completed result for replay until `ttl` has passed since
 * execution start, subject to the entry and byte budgets. Each retained entry
 * holds only its result. The cache releases the `fetch` closure and caller
 * signals when the execution settles. Failed and abandoned executions retain
 * no result. The next call under the key starts a new execution.
 *
 * A call joins an execution in flight before it replays a retained result.
 * An execution and a retained result can share a key while a caller that
 * refused the result refreshes it. Every call made during the refresh receives
 * the new result.
 *
 * The key must include every input that changes the result. Calls with the
 * same key can share one execution, regardless of the number of waiting
 * signals.
 */
export class QueryCache {
  private readonly flights = new Map<string, Flight>();
  private readonly results: LRUCache<string, { value: unknown; bytes: number }>;
  private readonly ttl: number;
  private readonly maxResultBytes: number;
  private readonly sizeOf: (value: unknown) => number;
  private readonly observer: QueryCacheObserver | undefined;

  constructor(options?: QueryCacheOptions) {
    const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
    const observer = options?.observer;
    this.ttl = options?.ttl ?? DEFAULT_TTL_MS;
    this.maxResultBytes = Math.min(options?.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES, maxBytes);
    this.sizeOf = options?.sizeOf ?? (() => 0);
    this.observer = observer;
    this.results = new LRUCache({
      max: options?.max ?? DEFAULT_MAX_RESULTS,
      maxSize: maxBytes,
      maxEntrySize: this.maxResultBytes,
      dispose: (entry, _key, reason) => observer?.dropped(entry.bytes, dropReason(reason)),
      ttl: this.ttl,
      // Without it an expired result stays until a later call reads its key
      // or the entry budget evicts it.
      ttlAutopurge: true,
    });
  }

  /**
   * Join the execution in flight under `key`, return the retained result under
   * it, or run `fetch`. `fetch` receives an **internal** signal that aborts
   * only when the execution has no more waiting callers — callers must pass it
   * to the driver (not their own `signal`), so one caller's abort can't cancel
   * the shared call. `signal` is the caller's own: an abort drops this caller
   * out and rejects with an `AbortError`.
   *
   * See {@link QueryCacheCallOptions} for reporting the outcome.
   *
   * `async` for the abort path below. An `async` caller that returns an
   * already-rejected promise adopts it one microtask after zone.js has already
   * reported it as unhandled, so in the browser a `return Promise.reject(…)`
   * here logs the cancellation to the console. Rejecting by `throw` keeps the
   * rejection inside this function's own promise, which the caller awaits.
   * Nothing here awaits, so the body still runs synchronously: `fetch` starts
   * and `onOutcome` fires before the call returns.
   */
  async getOrFetch<T>(
    key: string,
    signal: AbortSignal,
    fetch: (signal: AbortSignal) => Promise<T>,
    options?: QueryCacheCallOptions,
  ): Promise<T> {
    if (signal.aborted) {
      // Nothing is looked up, joined, or reported for a caller that is
      // already gone: any outcome would describe a read that never happened.
      throw toAbortError(signal);
    }

    const replay = options?.replay !== false;
    // An execution older than `ttl` keeps running for its own callers, and a
    // new caller does not join it: the age bound on a replayed result applies
    // to a joined one too.
    const running = this.flights.get(key);
    const joined =
      running && performance.now() - running.startedAt <= this.ttl ? running : undefined;
    // An execution runs under a key with a retained result only when a caller
    // refused that result, so the execution's result is the newer one.
    if (!joined && replay) {
      const retained = this.results.get(key);
      if (retained) {
        options?.onOutcome?.('hit');
        return retained.value as T;
      }
    }

    const flight = joined ?? this.start(key, fetch);
    flight.retain ||= replay;
    options?.onOutcome?.(joined ? 'shared' : 'miss');
    return this.join(key, flight, signal) as Promise<T>;
  }

  /** Runs `fetch` under an internal {@link AbortController} and registers it under `key`. */
  private start(key: string, fetch: (signal: AbortSignal) => Promise<unknown>): Flight {
    const controller = new AbortController();
    const flight: Flight = {
      controller,
      waiters: new Set(),
      startedAt: performance.now(),
      retain: false,
    };
    this.flights.set(key, flight);
    // The executor calls `fetch` synchronously, and a synchronous throw
    // rejects the promise.
    new Promise((resolve) => {
      resolve(fetch(controller.signal));
    }).then(
      (value) => {
        this.finish(key, flight, (waiter) => waiter.resolve(value));
        // Retained in the same job that resolves the callers, so the result
        // is there when a caller's continuation asks for the same key again.
        this.retain(key, flight, value);
      },
      (error: unknown) => this.finish(key, flight, (waiter) => waiter.reject(error)),
    );
    return flight;
  }

  /** Stops new callers from joining `flight` and settles the callers waiting on it. */
  private finish(key: string, flight: Flight, settle: (waiter: Waiter) => void): void {
    this.release(key, flight);
    for (const waiter of flight.waiters) {
      waiter.stopListening();
      settle(waiter);
    }
  }

  /** Retains a completed result when a later call may replay it. */
  private retain(key: string, flight: Flight, value: unknown): void {
    // A response can arrive after the last caller left and the fetch was
    // aborted; nobody asked to keep it.
    if (flight.controller.signal.aborted) {
      return;
    }
    if (!flight.retain && !this.results.has(key)) {
      return;
    }
    const remaining = this.ttl - (performance.now() - flight.startedAt);
    if (remaining <= 0) {
      return;
    }
    // The budget counts whole bytes and rejects a size of zero.
    const bytes = Math.max(1, Math.ceil(this.sizeOf(value)));
    if (bytes > this.maxResultBytes) {
      // The older result under the key is stale once a newer one exists.
      this.results.delete(key);
      this.observer?.refused(bytes);
      return;
    }
    this.results.set(key, { value, bytes }, { ttl: remaining, size: bytes });
    this.observer?.retained(bytes);
  }

  /** Stops new callers from joining `flight`. */
  private release(key: string, flight: Flight): void {
    if (this.flights.get(key) === flight) {
      this.flights.delete(key);
    }
  }

  /**
   * Waits on `flight` for one caller. An abort of `signal` rejects with an
   * `AbortError`, removes the caller from `flight` and, when it was the last
   * caller waiting, aborts the fetch. `flight` then holds no reference to
   * `signal`, whose abort reason retains the caller's stack frames.
   * `signal` must not be aborted yet — {@link QueryCache.getOrFetch} rejects
   * that case before it gets here.
   */
  private join(key: string, flight: Flight, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const leave = (): void => {
        flight.waiters.delete(waiter);
        if (flight.waiters.size === 0) {
          this.release(key, flight);
          flight.controller.abort();
        }
        reject(toAbortError(signal));
      };
      const waiter: Waiter = {
        resolve,
        reject,
        stopListening: () => signal.removeEventListener('abort', leave),
      };
      flight.waiters.add(waiter);
      signal.addEventListener('abort', leave, { once: true });
    });
  }
}

/** The observer's reason for a result that `lru-cache` removed. */
function dropReason(reason: LRUCache.DisposeReason): Exclude<DBCacheEvictionReason, 'oversized'> {
  if (reason === 'expire') {
    return 'expired';
  }
  if (reason === 'evict') {
    return 'capacity';
  }
  return 'replaced';
}

function toAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}
