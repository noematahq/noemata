import { Type } from '@uwdata/flechette';
import type { InMemoryOrderByItem } from '@noemata/sql/plan/query_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import { dictionaryValueType } from '@noemata/table/value_codec.ts';
import { compareUTF8 } from './in_memory_utf8_order.ts';

/** Sort with the dialect's string order while preserving numeric and NULL ordering. */
export function sortInMemoryTable(
  table: Table,
  sort: { items: readonly InMemoryOrderByItem<number>[]; strings: 'utf8' | 'utf16' },
): Table {
  return table.orderby(
    sort.items.map(({ column: index, desc }) => {
      const key = {
        column: table.names[index]!,
        direction: desc ? ('desc' as const) : ('asc' as const),
      };
      if (sort.strings !== 'utf8') {
        return key;
      }
      const type = dictionaryValueType(table.getChildAt(index)!.toArrow().type);
      return type.typeId === Type.Utf8 || type.typeId === Type.LargeUtf8
        ? { ...key, compareStrings: compareUTF8 }
        : key;
    }),
  );
}
