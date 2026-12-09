import type { Observable } from 'rxjs';
import type { Context, ContextDebugInfo } from './context.ts';
import type { ContextKeyLike } from './context_key.ts';
import type { ContextReadLedger } from './context_read_ledger.ts';
import type { ReadableContext } from './readable_context.ts';

/**
 * A read-through context wrapper that records every `get` into a
 * {@link ContextReadLedger}, and attaches the ledger's dependent to the entry
 * the key resolves to, before delegating to the wrapped context.
 * `has` is not recorded — probing for a key is not a data dependency
 * until the value is actually read.
 *
 * Wrapping an already-recording context re-wraps its inner context, so
 * reads are attributed to the node currently doing the reading rather
 * than stacking ledgers. Obtain instances via
 * {@link ContextReadLedger.recording}, which memoizes per wrapped context so
 * identity stays stable across cycles.
 */
export class RecordingContext implements ReadableContext {
  readonly inner: ReadableContext;
  readonly ledger: ContextReadLedger;

  constructor(inner: ReadableContext, ledger: ContextReadLedger) {
    this.inner = inner instanceof RecordingContext ? inner.inner : inner;
    this.ledger = ledger;
  }

  get<T = unknown>(key: ContextKeyLike<T>): Observable<Observable<T>> {
    this.ledger.read(this.inner, key);
    return this.inner.get<T>(key);
  }

  value$<T = unknown>(key: ContextKeyLike<T>): Observable<T> {
    this.ledger.read(this.inner, key);
    return this.inner.value$<T>(key);
  }

  has(key: ContextKeyLike): boolean {
    return this.inner.has(key);
  }

  resolveOwner(key: ContextKeyLike): Context | null {
    return this.inner.resolveOwner(key);
  }

  createChild(scope?: ReadableContext): ReadableContext {
    return this.inner.createChild(scope);
  }

  debug(): ContextDebugInfo {
    return this.inner.debug();
  }
}
