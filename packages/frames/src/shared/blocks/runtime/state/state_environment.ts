import { createContextKey } from '../context/context_key.ts';
import { peekContext } from '../context/peek_context.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { browserStateEnvironment } from './browser_state_environment.ts';

/**
 * The URL query-string medium behind `@expr/url_state`. A value occupies one
 * or more named params (a scalar key, or a timerange's `from` / `to`). Mirrors
 * the shape of {@link import('./url_params.ts')}'s `readParams` / `writeParams`
 * / `subscribeToUrl` so the browser medium is a thin passthrough.
 */
export interface UrlStateMedium {
  /** Current decoded values for the given param names (absent → `undefined`). */
  read(names: readonly string[]): Record<string, unknown>;
  /** Apply `values` in a single change — `undefined` removes a param. */
  write(values: Record<string, unknown>, options?: { replace?: boolean }): void;
  /** Subscribe to any change of the medium; returns an unsubscribe function. */
  subscribe(onChange: () => void): () => void;
}

/**
 * The keyed-store medium behind `@expr/local_state`. A structural subset of
 * {@link import('./local_storage_store.ts').LocalStorageStore}, so that store
 * (the browser singleton, or a fresh in-memory instance for headless runs)
 * satisfies it directly.
 */
export interface LocalStateMedium {
  /** Value at `key`, or `init()` when absent / unreadable. */
  get<T>(key: string, init: () => T): T;
  /** Store `value` at `key` and notify subscribers. */
  set(key: string, value: unknown): void;
  /** Remove `key` and notify subscribers. */
  remove(key: string): void;
  /** Subscribe to changes for `key`; returns an unsubscribe function. */
  subscribe(key: string, onChange: () => void): () => void;
}

/**
 * The external state media a frame renders against. Seeded on the engine root
 * context so the state expressions (`@expr/url_state`, `@expr/local_state`)
 * read from an injectable source rather than browser globals — the browser
 * supplies {@link browserStateEnvironment}, a headless run supplies an
 * in-memory one (see `memory_state_environment.ts`). This is the single seam
 * for both setting state up front and inspecting it after a render settles.
 */
export interface StateEnvironment {
  urlState: UrlStateMedium;
  localState: LocalStateMedium;
}

/**
 * Context key for the {@link StateEnvironment}. Identity-based and seeded at
 * the engine root (never injected via a `@block/context` extend map). When
 * unseeded, {@link readStateEnvironment} falls back to the browser medium, so
 * the running app needs no explicit seeding.
 */
export const StateEnvironmentContext = createContextKey<StateEnvironment>('StateEnvironment');

/**
 * The {@link StateEnvironment} of `context`, or the browser medium when none is
 * seeded. The environment is seeded as an already-resolved value, so a
 * synchronous peek reads it.
 */
export function readStateEnvironment(context: ReadableContext): StateEnvironment {
  return peekContext(context, StateEnvironmentContext) ?? browserStateEnvironment;
}
