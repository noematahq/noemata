import { type Observable, of } from 'rxjs';
import type { ContextKeyLike } from './context_key.ts';
import type { ReadableContext } from './readable_context.ts';
import type { Context, ContextDebugInfo } from './context.ts';

/**
 * A ScopeOverlay is a lightweight, read-only context wrapper used
 * for loops. In a `@block/expr/for` block iterating over 1000+ items,
 * creating a full Context per item would be expensive. A ScopeOverlay
 * instead holds a small map of overrides (item, index) and delegates
 * all other reads to its parent context.
 *
 * Override values are plain `Observable<T>`, returned as-is by `value$`.
 * `get` wraps an override in `of()` on first use, to match the
 * `Observable<Observable<T>>` return type. Since override sources are static
 * (never replaced), the outer Observable emits exactly once.
 *
 * In contrast to Context, ScopeOverlay does not support:
 * - Declaring new bindings
 * - Setting values
 * - Owning a zone
 * - Dependency tracking (delegates to parent)
 */
export class ScopeOverlay implements ReadableContext {
  private readonly parent: ReadableContext;
  private readonly overrides: Map<ContextKeyLike, Observable<unknown>>;
  /** The `get` result of each override read so far, kept so its identity is stable. */
  private wrappedOverrides: Map<ContextKeyLike, Observable<Observable<unknown>>> | undefined;

  constructor(parent: ReadableContext, overrides: Map<ContextKeyLike, Observable<unknown>>) {
    this.parent = parent;
    this.overrides = overrides;
  }

  get<T = unknown>(key: ContextKeyLike<T>): Observable<Observable<T>> {
    const override = this.overrides.get(key);
    if (!override) {
      return this.parent.get<T>(key);
    }
    this.wrappedOverrides ??= new Map();
    let wrapped = this.wrappedOverrides.get(key);
    if (!wrapped) {
      wrapped = of(override);
      this.wrappedOverrides.set(key, wrapped);
    }
    return wrapped as Observable<Observable<T>>;
  }

  value$<T = unknown>(key: ContextKeyLike<T>): Observable<T> {
    const override = this.overrides.get(key);
    if (override) {
      return override as Observable<T>;
    }
    return this.parent.value$<T>(key);
  }

  has(key: ContextKeyLike): boolean {
    if (this.overrides.has(key)) {
      return true;
    }
    return this.parent.has(key);
  }

  resolveOwner(key: ContextKeyLike): Context | null {
    return this.overrides.has(key) ? null : this.parent.resolveOwner(key);
  }

  createChild(scope: ReadableContext = this): ReadableContext {
    return this.parent.createChild(scope);
  }

  debug(): ContextDebugInfo {
    return this.parent.debug();
  }
}
