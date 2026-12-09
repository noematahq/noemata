import type { Column as ArrowColumn } from '@uwdata/flechette';
import { Table as ArrowTable } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { inMemoryColumnField, type InMemoryPlannedColumn } from './in_memory_arrow_type.ts';
import { CarriedColumnMeta } from './in_memory_column_meta.ts';
import type { InMemoryPlanProgram } from './in_memory_plan_program.ts';

/**
 * Returns `table` with `values` appended after its columns. `columns` supplies
 * the new column names and types. The result keeps the table and column
 * metadata. `program` caches the output field list for repeated executions
 * with the same input field list and `columns`.
 */
export function appendInMemoryColumns(
  table: Table,
  columns: readonly InMemoryPlannedColumn[],
  values: readonly ArrowColumn<unknown>[],
  program: InMemoryPlanProgram,
): Table {
  const { schema, children } = table.toArrow();
  const fields = program.outputFields(columns, schema.fields, () =>
    schema.fields.concat(columns.map(inMemoryColumnField)),
  );
  const carried = new CarriedColumnMeta();
  const names = table.names;
  for (const column of columns) {
    carried.carryComputed(table, names, column, column.output);
  }
  return Table.fromArrow(
    new ArrowTable({ ...schema, fields }, children.concat(values)),
    table.meta,
    carried.meta === undefined ? table.columnMeta : { ...table.columnMeta, ...carried.meta },
  );
}
