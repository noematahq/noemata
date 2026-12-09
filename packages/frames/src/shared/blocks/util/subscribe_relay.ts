import type { Observable, Subscription } from 'rxjs';

/**
 * Subscribe to a value stream purely to forward its emissions into a relay
 * sink — a state `Subject` or context binding — ignoring a terminal error.
 *
 * Relay effects subscribe to query- or expression-derived streams only to
 * mirror their *successful* values into adjacent state (pagination page,
 * session key, a `displayed` binding). Such a stream can error — e.g. a
 * `from:` that resolves to a non-table. That failure is already surfaced
 * exactly once through the node's primary data subscription (`useObservable`
 * → the error boundary, which renders it). Without an `error` handler here,
 * rxjs would *also* route the same error to `reportUnhandledError`,
 * double-reporting one handled failure as a stray unhandled error (and
 * crashing the headless validation process).
 *
 * Ignoring it keeps the relay's sink alive; the relay's subscription
 * terminates on error and is rebuilt when the query input next changes —
 * mirroring how `useObservable` settles to `rejected` and re-subscribes on a
 * new source. Use this only for relays whose error is reported elsewhere;
 * a stream that is the sole consumer of an error must keep a real handler.
 *
 * Subscribe the relay and primary data stream in the same render cycle. A
 * suspending hook between the subscriptions, such as `compile` while its
 * compiler loads, can let the relay's execution fail before the primary stream
 * subscribes. The shared source resets after an error, so the late primary
 * subscription runs it again.
 */
export function subscribeRelay<T>(source$: Observable<T>, next: (value: T) => void): Subscription {
  return source$.subscribe({ next, error: () => {} });
}
