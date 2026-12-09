import type { StateEnvironment, UrlStateMedium } from './state_environment.ts';
import { LocalStorageStore } from './local_storage_store.ts';
import { decodeParam, encodeParam } from './url_params.ts';

/**
 * In-memory {@link UrlStateMedium} for headless runs. Stores raw, encoded
 * param strings exactly as a query string would, so reads decode and writes
 * encode through the same {@link encodeParam} / {@link decodeParam} codec as
 * the browser medium — seeding `{ from: 'now-1h', to: 'now' }` behaves like
 * `?from=now-1h&to=now`.
 */
class MemoryUrlStateMedium implements UrlStateMedium {
  readonly #params: Map<string, string>;
  readonly #listeners = new Set<() => void>();

  constructor(initial?: Record<string, string>) {
    this.#params = new Map(Object.entries(initial ?? {}));
  }

  read(names: readonly string[]): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const name of names) {
      const raw = this.#params.get(name);
      result[name] = raw === undefined ? undefined : decodeParam(raw);
    }
    return result;
  }

  write(values: Record<string, unknown>): void {
    let changed = false;
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) {
        changed = this.#params.delete(name) || changed;
      } else {
        const encoded = encodeParam(value);
        if (this.#params.get(name) !== encoded) {
          this.#params.set(name, encoded);
          changed = true;
        }
      }
    }
    if (changed) {
      for (const onChange of [...this.#listeners]) {
        onChange();
      }
    }
  }

  subscribe(onChange: () => void): () => void {
    this.#listeners.add(onChange);
    return () => {
      this.#listeners.delete(onChange);
    };
  }
}

/** Initial state for a {@link createMemoryStateEnvironment}. */
export interface MemoryStateSeed {
  /** Raw query-param strings, as they would appear in a URL (`from=now-1h`). */
  url?: Record<string, string>;
  /** Stored localStorage entries, keyed by their full (frame-scoped) key. */
  local?: Record<string, unknown>;
}

/**
 * A fresh, isolated {@link StateEnvironment} backed by in-memory media — no
 * `window`, no shared global state. The local medium is a `LocalStorageStore`
 * with no backing `Storage`, whose in-memory cache is the source of truth, so
 * reads / writes / subscriptions all work headless. Each call is independent,
 * so concurrent runs never collide.
 */
export function createMemoryStateEnvironment(seed?: MemoryStateSeed): StateEnvironment {
  const localState = new LocalStorageStore(undefined);
  for (const [key, value] of Object.entries(seed?.local ?? {})) {
    localState.set(key, value);
  }
  return {
    urlState: new MemoryUrlStateMedium(seed?.url),
    localState,
  };
}
