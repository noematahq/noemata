/** Marks a key of the base that a {@link PatchedMap} removes. */
const REMOVED: unique symbol = Symbol('removed');

/** The fewest changes a {@link PatchedMap} keeps before {@link patchMap} flattens it. */
const MIN_CHANGES = 64;

/**
 * A read-only map made of a base map and a few changes to it. The base is
 * shared with the map it came from and is never mutated. Iteration yields the
 * base's keys in order, with changed values in place and removed keys
 * skipped, then the added keys in the order they were added.
 */
class PatchedMap<K, V> implements ReadonlyMap<K, V> {
  readonly size: number;
  readonly base: ReadonlyMap<K, V>;
  readonly changes: ReadonlyMap<K, V | typeof REMOVED>;

  constructor(base: ReadonlyMap<K, V>, changes: ReadonlyMap<K, V | typeof REMOVED>, size: number) {
    this.base = base;
    this.changes = changes;
    this.size = size;
  }

  get(key: K): V | undefined {
    if (!this.changes.has(key)) {
      return this.base.get(key);
    }
    const change = this.changes.get(key)!;
    return change === REMOVED ? undefined : change;
  }

  has(key: K): boolean {
    return this.changes.has(key) ? this.changes.get(key) !== REMOVED : this.base.has(key);
  }

  forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) {
      callback.call(thisArg, value, key, this);
    }
  }

  *entries(): MapIterator<[K, V]> {
    for (const [key, value] of this.base) {
      if (!this.changes.has(key)) {
        yield [key, value];
        continue;
      }
      const change = this.changes.get(key)!;
      if (change !== REMOVED) {
        yield [key, change];
      }
    }
    for (const [key, change] of this.changes) {
      if (change !== REMOVED && !this.base.has(key)) {
        yield [key, change];
      }
    }
  }

  *keys(): MapIterator<K> {
    for (const [key] of this.entries()) {
      yield key;
    }
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) {
      yield value;
    }
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }
}

/**
 * `map` with each `[key, value]` of `changes` set, or removed when `value` is
 * `undefined`. `map` is unchanged. The result shares the entries of `map`
 * instead of copying them, so a patch costs time in the number of changes
 * since the last copy. Once those exceed the square root of the shared
 * entries, or 64, the result is a new `Map` with every entry.
 */
export function patchMap<K, V>(
  map: ReadonlyMap<K, V>,
  changes: Iterable<readonly [K, V | undefined]>,
): ReadonlyMap<K, V> {
  const base = map instanceof PatchedMap ? map.base : map;
  const patched = new Map(map instanceof PatchedMap ? map.changes : []);
  let size = map.size;
  for (const [key, value] of changes) {
    const present = patched.has(key) ? patched.get(key) !== REMOVED : base.has(key);
    if (value === undefined) {
      if (present) {
        size -= 1;
      }
      if (base.has(key)) {
        patched.set(key, REMOVED);
      } else {
        patched.delete(key);
      }
    } else {
      if (!present) {
        size += 1;
      }
      patched.set(key, value);
    }
  }
  const result = new PatchedMap(base, patched, size);
  return patched.size > Math.max(MIN_CHANGES, Math.sqrt(base.size)) ? new Map(result) : result;
}
