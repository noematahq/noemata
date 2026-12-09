import { Table as ArrowTable } from '@uwdata/flechette';
import type { InMemoryArrayJoin } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { allocateTableArray } from '@noemata/table/table_arrays.ts';
import { inMemoryColumnField } from './in_memory_arrow_type.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import { listCell } from './in_memory_expression.ts';
import type { InMemoryPlanProgram } from './in_memory_plan_program.ts';

/**
 * Returns one row of `table` per element of the list that the operation's
 * expression evaluates to on the row, in row and element order, with the
 * element appended as the operation's output column. A row whose list is
 * empty or NULL has no output row. The result keeps the table and column
 * metadata.
 */
export function executeInMemoryArrayJoin(
  table: Table,
  operation: InMemoryArrayJoin<number>,
  program: InMemoryPlanProgram,
): Table {
  const rows = table.numRows;
  let total = 0;
  const cells = program.scope(table, (prepare) => {
    const array = prepare(operation.expression);
    const values = new Array<ArrayLike<unknown> | null>(rows);
    for (let row = 0; row < rows; row += 1) {
      const value = array.read(row);
      const cell = value === null ? null : listCell(value);
      values[row] = cell;
      total += cell?.length ?? 0;
    }
    return values;
  });
  const source = allocateTableArray(Int32Array, total);
  const writer = inMemoryColumnWriter(operation.type, total);
  let next = 0;
  for (let row = 0; row < rows; row += 1) {
    const cell = cells[row] ?? null;
    if (cell === null) {
      continue;
    }
    for (let index = 0; index < cell.length; index += 1) {
      source[next] = row;
      next += 1;
      writer.add(cell[index]);
    }
  }
  const expanded = table.take(source);
  const { schema, children } = expanded.toArrow();
  const fields = program.outputFields(operation, schema.fields, () =>
    schema.fields.concat(inMemoryColumnField(operation)),
  );
  return Table.fromArrow(
    new ArrowTable({ ...schema, fields }, children.concat(writer.finish())),
    expanded.meta,
    expanded.columnMeta,
  );
}
