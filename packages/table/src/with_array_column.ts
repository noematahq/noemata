import { columnFromArray, utf8 } from '@uwdata/flechette';
import type { Table } from '@noemata/table/table.ts';

/**
 * Return a new {@link Table} with a string column appended, one value per
 * row of the input. Complements {@link withConstantColumn} for the case
 * where the appended column carries per-row values (a synthetic caption,
 * a materialised palette lookup, a dash-pattern column mapped from a
 * style column).
 */
export function withArrayColumn(table: Table, name: string, values: readonly string[]): Table {
  return table.append([name, columnFromArray(values as string[], utf8())]);
}
