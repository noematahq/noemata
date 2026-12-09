import { Table } from '@noemata/table/table.ts';
import { agreedFormat } from '@noemata/format/format_utils.ts';

/** Synthetic columns the value-list fold produces: the series label and its value. */
export const SERIES_COLUMN = '__series';
export const VALUE_COLUMN = '__value';

/** Transient column carrying which value-as-name column each folded row reads. */
const EXPR_COLUMN = '__expr';

/** Converts named value columns to `__series` and `__value` rows while preserving other columns. */
export function foldValueSeries(table: Table, exprs: string[], labels: string[]): Table {
  const idColumns = table.names.filter((name) => !exprs.includes(name));
  const valueType = table.getChild(exprs[0]!).type;
  const series = Table.fromArrays({ [SERIES_COLUMN]: labels, [EXPR_COLUMN]: exprs });
  const format = agreedFormat(exprs.map((name) => table.columnMeta[name]?.format));

  const folded = table
    .cross(series)
    .derive({
      [VALUE_COLUMN]: { fn: (row) => row[String(row[EXPR_COLUMN])], type: valueType },
    })
    .select([...idColumns, SERIES_COLUMN, VALUE_COLUMN]);
  return format === undefined ? folded : folded.withColumnMeta({ [VALUE_COLUMN]: { format } });
}
