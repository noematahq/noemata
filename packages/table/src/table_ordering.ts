/**
 * One key of a table's row order: the rows are sorted by `column` in
 * `direction`, and within equal values by the next key.
 */
export interface TableOrderKey {
  readonly column: string;
  readonly direction: 'asc' | 'desc';
  /**
   * Where nulls sort. Absent when the producer sorted them by its own default,
   * such as an SQL `ORDER BY` without `NULLS FIRST` or `NULLS LAST`.
   */
  readonly nulls?: 'first' | 'last';
}

/** The row order of a table whose order is unknown. */
export const NO_ORDERING: readonly TableOrderKey[] = Object.freeze([]);

/** The longest prefix of `ordering` whose columns `keeps` accepts. */
export function orderingPrefix(
  ordering: readonly TableOrderKey[],
  keeps: (column: string) => boolean,
): readonly TableOrderKey[] {
  let length = 0;
  while (length < ordering.length && keeps(ordering[length]!.column)) {
    length += 1;
  }
  return length === ordering.length ? ordering : ordering.slice(0, length);
}

/** `ordering` with each column renamed by `renames` (`{ oldName: newName }`). */
export function renamedOrdering(
  ordering: readonly TableOrderKey[],
  renames: Readonly<Record<string, string>>,
): readonly TableOrderKey[] {
  if (!ordering.some((key) => Object.hasOwn(renames, key.column))) {
    return ordering;
  }
  return ordering.map((key) =>
    Object.hasOwn(renames, key.column) ? { ...key, column: renames[key.column]! } : key,
  );
}

/** Whether two orderings have the same keys. */
export function sameOrdering(
  left: readonly TableOrderKey[],
  right: readonly TableOrderKey[],
): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((key, index) => {
        const other = right[index]!;
        return (
          key.column === other.column &&
          key.direction === other.direction &&
          key.nulls === other.nulls
        );
      }))
  );
}
