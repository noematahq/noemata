import type { DataType } from '@uwdata/flechette';
import { columnFromArray, float64, int64, utf8 } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import type { Table } from '@noemata/table/table.ts';

/**
 * Return a new {@link Table} with a column of constant value
 * appended on every row. Used for synthetic categorical channels
 * (e.g. the `__series` label-promotion channel in the plot reducer).
 *
 * The Arrow type is inferred from `value`'s JS type when not given:
 * numbers → `Float64`, strings → `Utf8`, bigints → `Int64`, and
 * booleans → built via the generic column builder with `bool()`. Other
 * values require an explicit `type` argument, since handing a non-primitive to
 * `columnFromArray` without a type triggers Flechette's struct
 * inference and the cryptic "Mixed types detected" error.
 */
export function withConstantColumn(
  table: Table,
  name: string,
  value: unknown,
  type?: DataType,
): Table {
  const n = table.numRows;
  if (typeof value === 'number') {
    return table.append([
      name,
      columnFromArrayWithBigIntExtraction(new Float64Array(n).fill(value), type ?? float64()),
    ]);
  }
  if (typeof value === 'string') {
    return table.append([
      name,
      columnFromArrayWithBigIntExtraction(new Array<string>(n).fill(value), type ?? utf8()),
    ]);
  }
  if (typeof value === 'bigint') {
    return table.append([
      name,
      columnFromArrayWithBigIntExtraction(new Array<bigint>(n).fill(value), type ?? int64()),
    ]);
  }
  if (type === undefined && value !== null && (typeof value !== 'object' || value === null)) {
    return table.append([name, columnFromArray(new Array<unknown>(n).fill(value))]);
  }
  if (type === undefined) {
    const describe =
      value === null
        ? 'null'
        : Array.isArray(value)
          ? 'array'
          : ((value as object).constructor?.name ?? typeof value);
    throw new Error(
      `withConstantColumn("${name}"): cannot infer Arrow type for a non-primitive value (got ${describe}). Pass an explicit \`type\`.`,
    );
  }
  return table.append([
    name,
    columnFromArrayWithBigIntExtraction(new Array<unknown>(n).fill(value), type),
  ]);
}
