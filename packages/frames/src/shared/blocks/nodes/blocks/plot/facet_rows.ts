import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { MarkWithDataTable } from './mark_with_data_table.ts';

/**
 * The `fy` rows a faceted plot draws, in the order Plot lays them out: the
 * authored facet domain as given, else the distinct values of every mark's
 * `fy` column sorted ascending (Plot's implicit ordinal domain).
 */
export function facetRowValues(
  marks: readonly MarkWithDataTable[],
  domain: readonly (string | number)[] | undefined,
): unknown[] {
  if (domain !== undefined) {
    return [...domain];
  }
  return markChannelValues(marks, 'fy').sort(ascending);
}

/**
 * The distinct non-null values of the column each mark binds to `channel`, in
 * the order they first appear. Marks with a constant or unbound channel add none.
 */
export function markChannelValues(marks: readonly MarkWithDataTable[], channel: string): unknown[] {
  const values = new Set<unknown>();
  for (const { mark, table } of marks) {
    const { value } = fromExternalVariant(mark);
    const column = channel in value ? (value as Record<string, unknown>)[channel] : undefined;
    if (typeof column !== 'string') {
      continue;
    }
    const vector = table.tryGetChild(column);
    if (!vector) {
      continue;
    }
    for (const entry of vector.toArray()) {
      if (entry != null) {
        values.add(entry);
      }
    }
  }
  return [...values];
}

/** Plot's `ascendingDefined` order for an implicit ordinal domain. */
export function ascending(a: unknown, b: unknown): number {
  const left = a as number;
  const right = b as number;
  return left < right ? -1 : left > right ? 1 : 0;
}
