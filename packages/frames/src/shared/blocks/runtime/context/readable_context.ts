import type { Observable } from 'rxjs';
import type { ContextKeyLike } from './context_key.ts';
import type { Context, ContextDebugInfo } from './context.ts';

/**
 * A read-only view into a context. Both Context and ScopeOverlay
 * implement this interface so consumers do not need to distinguish
 * between them.
 *
 * `get()` returns `Observable<Observable<T>>` — a stream of value
 * sources. The outer Observable emits a new inner Observable each
 * time the source for that key is replaced (e.g. by
 * `context.update()`). Most consumers read
 * {@link ReadableContext.value$}, the flattened stream, through
 * `useContext(key)` or `useContext$(key)`. Use `get()` only when you need the
 * source itself, such as a binding's `Subject` or a synchronous peek.
 */
export interface ReadableContext {
  /**
   * Get the source stream for a context value. Returns
   * `Observable<Observable<T>>` — emits a new inner Observable when
   * the source is replaced.
   *
   * @throws ContextKeyNotFoundError if the key is not declared in any
   * ancestor.
   */
  get<T = unknown>(key: ContextKeyLike<T>): Observable<Observable<T>>;

  /**
   * The values of `key`, flattened across source replacements. The context
   * that declares the key keeps one shared stream per key, so readers do not
   * each subscribe their own `switchAll()` chain.
   *
   * @throws ContextKeyNotFoundError if the key is not declared in any
   * ancestor.
   */
  value$<T = unknown>(key: ContextKeyLike<T>): Observable<T>;

  /**
   * Check whether a key is declared in this context or any ancestor.
   */
  has(key: ContextKeyLike): boolean;

  /**
   * Create a child context for nested scopes. Returns a full
   * `ReadableContext` (concrete type is `Context`).
   * `scope` preserves an overlay while its underlying Context owns the child lifetime.
   */
  createChild(scope?: ReadableContext): ReadableContext;
  /** Concrete owner of a binding, or null for a read-only overlay value. */
  resolveOwner(key: ContextKeyLike): Context | null;
  debug(): ContextDebugInfo;
}
