let counter = 0;

/**
 * One unique table prefix per test case keeps schemas isolated on a shared
 * instance. `Date.now()` keeps prefixes monotonic for easy debugging; the
 * counter keeps two cases started in the same millisecond apart.
 */
export function uniqueTestPrefix(base: string): string {
  return `${base}_${Date.now().toString(36)}_${(counter++).toString(36)}`;
}
