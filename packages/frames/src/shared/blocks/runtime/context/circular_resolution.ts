import type { Observable, Subscriber, TeardownLogic } from 'rxjs';
import {
  evaluateSource,
  SourceStream,
  type MaybePromise,
} from '../expressions/expression_source.ts';
import { settleSource, type Settlement } from '../expressions/update_batch.ts';
import type { ContextKeyLike } from './context_key.ts';
import type { ReadableContext } from './readable_context.ts';

interface ResolutionFrame {
  context: ReadableContext;
  key: ContextKeyLike;
  /** Whether this entry's source has delivered a value during this subscribe. */
  emitted: boolean;
  /** Builds the error for a cycle through this entry, given the keys in read order. */
  cycleError: (path: readonly ContextKeyLike[]) => Error;
}

/**
 * Entries whose sources are being subscribed, with the innermost entry last.
 * A slot replays its source synchronously, so synchronous sibling resolution
 * chains share this stack without overlapping unrelated subscriptions.
 */
const resolutionStack: ResolutionFrame[] = [];

/**
 * The error for a read of `key` on `context` while that entry is subscribing
 * and has not emitted, or `null` when the read is not part of a cycle.
 *
 * Re-entrance after an entry emits is a diamond: the replay answers the
 * sibling's read immediately. Re-entrance before the first emission is a
 * cycle because neither entry can produce a value.
 */
export function circularResolutionError(
  context: ReadableContext,
  key: ContextKeyLike,
): Error | null {
  const start = resolutionStack.findLastIndex(
    (frame) => frame.context === context && frame.key === key,
  );
  if (start === -1 || resolutionStack[start].emitted) {
    return null;
  }
  const frame = resolutionStack[start];
  return frame.cycleError([...resolutionStack.slice(start).map((f) => f.key), key]);
}

/**
 * Tracks `source$` as the entry `key` of `context` while it subscribes, so a
 * synchronous read of the same entry before its first value errors with
 * `cycleError`. The guard detects synchronous resolution chains; a sibling
 * read started asynchronously, such as from a query result, is not detected.
 * `evaluate()` tracks the entry the same way while `source$` evaluates, and
 * throws `cycleError` for a synchronous read of the entry during that call.
 */
export function guardCircularResolution<T>(
  context: ReadableContext,
  key: ContextKeyLike,
  source$: Observable<T>,
  cycleError: (path: readonly ContextKeyLike[]) => Error,
): Observable<T> {
  return new GuardedResolution(context, key, source$, cycleError);
}

class GuardedResolution<T> extends SourceStream<T> {
  private readonly context: ReadableContext;
  private readonly key: ContextKeyLike;
  private readonly source$: Observable<T>;
  private readonly cycleError: (path: readonly ContextKeyLike[]) => Error;

  constructor(
    context: ReadableContext,
    key: ContextKeyLike,
    source$: Observable<T>,
    cycleError: (path: readonly ContextKeyLike[]) => Error,
  ) {
    super(subscribeToGuardedResolution);
    this.context = context;
    this.key = key;
    this.source$ = source$;
    this.cycleError = cycleError;
  }

  attach(subscriber: Subscriber<T>): TeardownLogic {
    const cycle = circularResolutionError(this.context, this.key);
    if (cycle) {
      subscriber.error(cycle);
      return;
    }
    const frame = this.frame();
    resolutionStack.push(frame);
    try {
      return this.source$.subscribe({
        next: (value) => {
          frame.emitted = true;
          subscriber.next(value);
        },
        error: (error) => subscriber.error(error),
        complete: () => subscriber.complete(),
      });
    } finally {
      resolutionStack.pop();
    }
  }

  override settleHeld(settlement: Settlement): void {
    settleSource(this.source$, settlement);
  }

  evaluate(): MaybePromise<T> {
    const cycle = circularResolutionError(this.context, this.key);
    if (cycle) {
      throw cycle;
    }
    resolutionStack.push(this.frame());
    try {
      return evaluateSource(this.source$, null);
    } finally {
      resolutionStack.pop();
    }
  }

  private frame(): ResolutionFrame {
    return { context: this.context, key: this.key, emitted: false, cycleError: this.cycleError };
  }
}

function subscribeToGuardedResolution<T>(
  this: Observable<T>,
  subscriber: Subscriber<T>,
): TeardownLogic {
  return (this as GuardedResolution<T>).attach(subscriber);
}
