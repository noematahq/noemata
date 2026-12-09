import type { Column as ArrowColumn } from '@uwdata/flechette';
import type {
  InMemoryComputedColumn,
  InMemoryExpression,
  InMemoryQueryPlan,
  InMemoryQuerySource,
  InMemoryRowCount,
} from '@noemata/sql/plan/query_plan.ts';
import { rowCountValue } from '@noemata/sql/plan/in_memory_row_count.ts';
import type { Table } from '@noemata/table/table.ts';
import { allocateTableArray } from '@noemata/table/table_arrays.ts';
import { densify } from '../blocks/nodes/expressions/densify/densify.ts';
import { sortInMemoryTable } from './in_memory_sort.ts';
import { executeInMemoryJoin } from './in_memory_join.ts';
import { executeInMemoryAggregate } from './in_memory_aggregate.ts';
import { executeInMemoryWindow } from './in_memory_window.ts';
import { executeInMemoryArrayJoin } from './in_memory_array_join.ts';
import { appendInMemoryColumns } from './append_in_memory_columns.ts';
import { executeInMemoryChanges } from './in_memory_changes.ts';
import { concatInMemoryArms } from './in_memory_union.ts';
import { projectExternalColumns, projectInMemoryColumns } from './project_in_memory_columns.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import type { InMemoryPlanExecution } from './in_memory_plan_expressions.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';

/**
 * Differences from ClickHouse query results:
 * - Nulls in nested columns remain null here; ClickHouse returns type defaults.
 * - Projected, joined, and copied columns keep the `columnMeta` of the input
 *   column they read. GROUP BY keys keep metadata when they name an input
 *   column. UNION ALL columns keep metadata when every arm has equal metadata
 *   at that position. Remote query results omit `columnMeta` from Arrow IPC.
 * - GROUP BY and `count(DISTINCT …)` group all NaN values together here.
 *   ClickHouse compares bit patterns, so `nan` and `-nan` are separate values.
 * TODO: Rebuild `columnMeta` from the view definition for remote query results.
 */

/**
 * Execute each table operation in plan order. Every input must be supplied
 * under its planned name, and `execution` supplies the values of the plan's
 * parameter constants.
 */
export function executeInMemoryPlan(
  plan: InMemoryQueryPlan<number>,
  externalTables: ReadonlyMap<string, Table>,
  execution: InMemoryPlanExecution,
): Table {
  const program = execution.program ?? new InMemoryPlanProgram();
  return program.run(execution.parameters, () => executePlan(plan, externalTables, program));
}

function executePlan(
  plan: InMemoryQueryPlan<number>,
  externalTables: ReadonlyMap<string, Table>,
  program: InMemoryPlanProgram,
): Table {
  let table = materializeSource(plan.source, externalTables, program);
  const { operations } = plan;
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index]!;
    if ('filter' in operation) {
      table = filterTable(table, operation.filter.predicate, program);
    } else if ('sort' in operation) {
      table = sortInMemoryTable(table, operation.sort);
    } else if ('slice' in operation) {
      const offset = rowCount(operation.slice.offset, program);
      const { limit } = operation.slice;
      table = table.slice(offset, limit === null ? undefined : offset + rowCount(limit, program));
    } else if ('compute' in operation) {
      const { columns } = operation.compute;
      const values = computeColumns(table, columns, program);
      const next = operations[index + 1];
      if (next !== undefined && 'project' in next) {
        // The projection reads the computed columns after the table's own, so
        // no table of the input and computed columns is built.
        table = projectInMemoryColumns(table, next.project.columns, program, {
          columns,
          values,
        });
        index += 1;
      } else {
        table = appendInMemoryColumns(table, columns, values, program);
      }
    } else if ('window' in operation) {
      table = executeInMemoryWindow(table, operation.window, program);
    } else if ('project' in operation) {
      table = projectInMemoryColumns(table, operation.project.columns, program);
    } else if ('array_join' in operation) {
      table = executeInMemoryArrayJoin(table, operation.array_join, program);
    } else if ('changes' in operation) {
      table = executeInMemoryChanges(table, operation.changes, program);
    } else if ('densify' in operation) {
      const { along, by, fill } = operation.densify;
      const names = table.names;
      table = densify(table, {
        along: names[along]!,
        by: by.map((position) => names[position]!),
        fill,
      });
    } else {
      table = executeInMemoryAggregate(table, operation.aggregate, program);
    }
  }
  return table;
}

/**
 * The value of a `LIMIT` or `OFFSET` count. The executor's specialisation
 * refuses an execution whose count parameter is not a row count.
 */
function rowCount(count: InMemoryRowCount, program: InMemoryPlanProgram): number {
  if (typeof count === 'number') {
    return count;
  }
  const value = rowCountValue(program.parameter(count.parameter));
  if (value === undefined) {
    throw new RangeError(`Execution parameter ${count.parameter} is not a row count.`);
  }
  return value;
}

/** Returns the rows for which `predicate` evaluates to true. */
function filterTable(
  table: Table,
  predicate: InMemoryExpression<number>,
  program: InMemoryPlanProgram,
): Table {
  return program.scope(table, (prepare) => {
    const prepared = prepare(predicate);
    if (table.numRows === 0) {
      return table;
    }
    if (!prepared.rowDependent && !prepared.volatile) {
      return prepared.read(0) === true ? table : table.slice(0, 0);
    }
    const keep = allocateTableArray(Int32Array, table.numRows);
    let kept = 0;
    for (let row = 0; row < table.numRows; row += 1) {
      if (prepared.read(row) === true) {
        keep[kept] = row;
        kept += 1;
      }
    }
    return kept === table.numRows ? table : table.take(keep.subarray(0, kept));
  });
}

/** Evaluates each planned column and returns its Arrow column. */
function computeColumns(
  table: Table,
  columns: readonly InMemoryComputedColumn<number>[],
  program: InMemoryPlanProgram,
): ArrowColumn<unknown>[] {
  return program.scope(table, (prepare) => {
    const readers = columns.map((column) => prepare(column.expression));
    const writers = columns.map((column) => inMemoryColumnWriter(column.type, table.numRows));
    // Row by row, so the scope evaluates a subexpression that several
    // columns share once per row.
    for (let row = 0; row < table.numRows; row += 1) {
      for (let index = 0; index < readers.length; index += 1) {
        writers[index]!.add(readers[index]!.read(row));
      }
    }
    return writers.map((writer) => writer.finish());
  });
}

function materializeSource(
  source: InMemoryQuerySource<number>,
  externalTables: ReadonlyMap<string, Table>,
  program: InMemoryPlanProgram,
): Table {
  if ('external_table' in source) {
    const table = externalTables.get(source.external_table.name);
    if (!table) {
      throw new Error(
        `executeInMemoryPlan: external table "${source.external_table.name}" was not provided`,
      );
    }
    return table;
  }
  if ('external_columns' in source) {
    const external = source.external_columns;
    const table = externalTables.get(external.name);
    if (!table) {
      throw new Error(`executeInMemoryPlan: external table "${external.name}" was not provided`);
    }
    return projectExternalColumns(table, external, program);
  }
  if ('join' in source) {
    return executeInMemoryJoin(
      source.join,
      materializeSource(source.join.left, externalTables, program),
      materializeSource(source.join.right, externalTables, program),
      program,
    );
  }
  if ('union_all' in source) {
    const { arms } = source.union_all;
    const tables = new Array<Table>(arms.length);
    for (let index = 0; index < arms.length; index++) {
      tables[index] = executePlan(arms[index]!, externalTables, program);
    }
    return concatInMemoryArms(tables, source.union_all);
  }
  return executePlan(source.subquery.plan, externalTables, program);
}
