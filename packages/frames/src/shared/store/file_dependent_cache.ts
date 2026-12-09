/**
 * A value derived from files, with the workspace paths it was derived from.
 * `paths` also lists paths that did not exist, because creating one of them
 * changes the value.
 *
 * The cache keeps a `value` until one of its paths changes. It returns a
 * `transient` value to the loads waiting on the derivation and does not keep
 * it. Derive a `transient` value when it contains a failure, such as a failed
 * read, that the next derivation may not repeat.
 */
export type FileDerived<V> =
  { value: V; paths: Iterable<string> } | { transient: V; paths: Iterable<string> };

interface Loading<V> {
  promise: Promise<FileDerived<V>>;
  /** The version at which the derivation started. */
  started: number;
}

/**
 * A cache of values derived from files, invalidated by path. `invalidate`
 * drops every settled value that depends on a changed path and records the
 * change, so a load that was in flight during the change does not settle into
 * the cache. Concurrent loads of one id share one derivation. A load that
 * joins a derivation started before an invalidation takes its value only if
 * none of its paths changed since it started, and derives again otherwise; the
 * callers that started the derivation keep its value. A rejected derivation
 * is not cached, and a `transient` value is not kept.
 */
export class FileDependentCache<V> {
  private readonly settled = new Map<string, { value: V; paths: ReadonlySet<string> }>();
  private readonly loading = new Map<string, Loading<V>>();
  /** Counts the `invalidate` and `clear` calls. */
  private version = 0;
  /** The version at which each path last changed. */
  private readonly changedAt = new Map<string, number>();
  /** The version of the latest `clear`, which changes every path. */
  private clearedAt = 0;
  private readonly drop: (value: V) => void;
  private dropped = 0;

  /**
   * `drop` is called once with each settled value that `invalidate` or
   * `clear` removes. It is not called with a value that the cache did not
   * keep: a `transient` value, and a value whose paths changed during its
   * derivation. The loads that receive such a value own it.
   */
  constructor(drop: (value: V) => void = () => {}) {
    this.drop = drop;
  }

  /** The settled value of `id`, else the load in flight for it, else a new load. */
  load(id: string, derive: () => Promise<FileDerived<V>>): Promise<V> {
    const settled = this.settled.get(id);
    if (settled !== undefined) {
      return Promise.resolve(settled.value);
    }
    const inflight = this.loading.get(id);
    if (inflight !== undefined) {
      return inflight.promise.then((derived) =>
        this.changedSince(new Set(derived.paths), inflight.started)
          ? this.load(id, derive)
          : valueOf(derived),
      );
    }
    const started = this.version;
    const promise = derive();
    const loading: Loading<V> = { promise, started };
    const done = () => {
      if (this.loading.get(id) === loading) {
        this.loading.delete(id);
      }
    };
    promise.then((derived) => {
      done();
      const dependencies = new Set(derived.paths);
      if ('value' in derived && !this.changedSince(dependencies, started)) {
        this.settled.set(id, { value: derived.value, paths: dependencies });
      }
    }, done);
    this.loading.set(id, loading);
    return promise.then(valueOf);
  }

  /** The settled value of `id`, or `undefined` when the cache keeps none. */
  kept(id: string): V | undefined {
    return this.settled.get(id)?.value;
  }

  /** The number of settled values that `invalidate` and `clear` removed so far. */
  get drops(): number {
    return this.dropped;
  }

  /** The settled values. */
  *values(): IterableIterator<V> {
    for (const { value } of this.settled.values()) {
      yield value;
    }
  }

  /**
   * Drops every settled value that depends on one of `paths`. Returns their
   * ids and the ids of the loads in flight, whose paths are not known yet.
   */
  invalidate(paths: ReadonlySet<string>): string[] {
    this.version += 1;
    for (const path of paths) {
      this.changedAt.set(path, this.version);
    }
    const dropped: string[] = [];
    const values: V[] = [];
    for (const [id, entry] of this.settled) {
      if (setsIntersect(entry.paths, paths)) {
        this.settled.delete(id);
        dropped.push(id);
        values.push(entry.value);
      }
    }
    this.dropped += values.length;
    values.forEach(this.drop);
    return [...dropped, ...this.loading.keys()];
  }

  /**
   * Drops every settled value. A derivation in flight does not settle into
   * the cache, and a load that joins it derives again.
   */
  clear(): void {
    this.version += 1;
    this.clearedAt = this.version;
    const values = [...this.values()];
    this.settled.clear();
    this.dropped += values.length;
    values.forEach(this.drop);
  }

  private changedSince(paths: ReadonlySet<string>, version: number): boolean {
    if (this.clearedAt > version) {
      return true;
    }
    for (const path of paths) {
      if ((this.changedAt.get(path) ?? 0) > version) {
        return true;
      }
    }
    return false;
  }
}

function valueOf<V>(derived: FileDerived<V>): V {
  return 'value' in derived ? derived.value : derived.transient;
}

export function setsIntersect(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const value of small) {
    if (large.has(value)) {
      return true;
    }
  }
  return false;
}
