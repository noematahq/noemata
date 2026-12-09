import type { InMemoryPlanWork } from '@noemata/sql/plan/in_memory_plan_work.ts';
import type { Table } from '@noemata/table/table.ts';

/** Count input cells from a plan's routing facts without materializing executable instructions. */
export function inMemoryPlanCells(
  work: readonly InMemoryPlanWork[],
  tables: ReadonlyMap<string, Table>,
): number {
  let cells = 0;
  for (const source of work) {
    const table = tables.get(source.name);
    if (table === undefined || !source.touches_rows) {
      continue;
    }
    let rows = table.numRows;
    for (const { offset, limit } of source.slices) {
      rows = Math.max(0, Math.min(rows - offset, limit ?? rows));
    }
    let columns = table.numCols;
    if (source.columns !== null) {
      columns = 0;
      for (const position of source.columns) {
        if (position < table.numCols) {
          columns++;
        }
      }
    }
    cells += rows * columns;
  }
  return cells;
}
