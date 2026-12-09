/**
 * Whether two hook dependency lists are element-wise identical.
 *
 * An index loop rather than `every`: this runs on every `useMemo` and
 * `useEffect` in the tree, on every cycle, and a callback would allocate a
 * closure over the second list each time.
 */
export function depsEqual(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
