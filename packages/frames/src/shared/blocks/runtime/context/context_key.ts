/**
 * A typed key for context values. Provides type safety when reading
 * context values via `useContext(key)`.
 *
 * Created via `createContextKey<T>()`. The key is identity-based —
 * the object reference itself is used as the map key. Raw strings
 * are also accepted by all context APIs via the `ContextKeyLike` union.
 */
export interface ContextKey<T = unknown> {
  readonly displayName?: string;
  /** Type brand — not used at runtime. */
  readonly _T?: T;
}

/** Accepted by all context APIs: either a typed key or a raw string. */
export type ContextKeyLike<T = unknown> = ContextKey<T> | string;

export function createContextKey<T>(displayName?: string): ContextKey<T> {
  return { displayName };
}

/** Format a context key for display in error messages and debugging. */
export function formatContextKey(key: ContextKeyLike): string {
  if (typeof key === 'string') {
    return key;
  }
  return key.displayName ?? String(key);
}
