import type { Format } from '@noemata/format/format.ts';
import type { Table } from '@noemata/table/table.ts';
import { declaredChannelFormat } from '../declared_channel_format.ts';

/**
 * The formats a hierarchy block's `value` and `color` columns were declared
 * with. A treemap and an arc draw a measure with no axis on it, so these are
 * what `scales.value.format` / `scales.color.format` fall back to. Read
 * alongside the hierarchy so both come off the same result.
 */
export function declaredHierarchyFormats(
  table: Table,
  value: string | undefined,
  color: string | undefined,
): { value: Format | undefined; color: Format | undefined } {
  return {
    value: declaredChannelFormat(table, value),
    color: declaredChannelFormat(table, color),
  };
}
