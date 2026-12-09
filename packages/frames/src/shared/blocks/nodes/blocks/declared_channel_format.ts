import type { Format } from '@noemata/format/format.ts';
import type { Table } from '@noemata/table/table.ts';
import { columnKindFromArrowType } from './plot/plot_infer_scales.ts';

/**
 * The format a channel's column was declared with, for a chart whose measure
 * has no axis to carry one — a waffle's or a waterfall's colour, a treemap's or
 * an arc's value and colour. An authored `scales.*.format` is resolved
 * separately and wins over this.
 *
 * Only a numeric column answers, matching the gate a plot's colour scale
 * applies: a categorical encoding holds series names, and rendering those
 * through a numeric format would rewrite them (`'1024'` reading as `1K`).
 */
export function declaredChannelFormat(
  table: Table,
  column: string | undefined,
): Format | undefined {
  if (column === undefined || !table.hasColumn(column)) {
    return undefined;
  }
  const format = table.columnMeta[column]?.format;
  if (format === undefined) {
    return undefined;
  }
  return columnKindFromArrowType(table.getChild(column).type) === 'quantitative'
    ? format
    : undefined;
}
