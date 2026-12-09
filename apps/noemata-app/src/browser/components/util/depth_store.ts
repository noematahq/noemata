/**
 * A depth-keyed store for use with React's `useSyncExternalStore`.
 *
 * Values are stored by integer depth and the snapshot is always returned in
 * ascending depth order. The snapshot reference is stable between mutations —
 * a new array is created only when the contents change.
 *
 * Consumers that need the highest occupied depth read it from
 * `getSnapshot().length - 1` (or `-1` when empty). The store doesn't
 * track it separately; callers are expected to register depths
 * contiguously from zero (both current consumers — `TopBarScope`,
 * `@element/drawer` — do this structurally via React context).
 */
export interface DepthStore<T> {
  /** Register or overwrite the value at `depth`. Notifies subscribers. */
  set(depth: number, value: T): void;
  /** Remove the value at `depth`. Notifies subscribers. */
  delete(depth: number): void;
  /** Return the entry at `depth` without subscribing. */
  peek(depth: number): T | undefined;
  /** Subscribe to mutations. Returns an unsubscribe function. */
  subscribe(cb: () => void): () => void;
  /** Return the current snapshot, ordered by ascending depth. */
  getSnapshot(): T[];
}

export function createDepthStore<T>(): DepthStore<T> {
  const entries = new Map<number, T>();
  const listeners = new Set<() => void>();
  let snapshot: T[] = [];

  function buildSnapshot() {
    snapshot = [...entries.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  }

  function notify() {
    for (const cb of listeners) {
      cb();
    }
  }

  return {
    set(depth, value) {
      entries.set(depth, value);
      buildSnapshot();
      notify();
    },
    delete(depth) {
      entries.delete(depth);
      buildSnapshot();
      notify();
    },
    peek(depth) {
      return entries.get(depth);
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    getSnapshot() {
      return snapshot;
    },
  };
}
