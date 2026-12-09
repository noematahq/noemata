import { Table as ArrowTable, type Column as ArrowColumn, type Field } from '@uwdata/flechette';
import type { InMemoryExternalColumns } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { CarriedColumnMeta } from './in_memory_column_meta.ts';
import {
  inMemoryColumnField,
  inMemoryField,
  type InMemoryPlannedColumn,
} from './in_memory_arrow_type.ts';
import type { InMemoryPlanProgram } from './in_memory_plan_program.ts';

/** Computed columns available to a projection after the table's columns. */
interface AppendedColumns {
  readonly columns: readonly InMemoryPlannedColumn[];
  readonly values: readonly ArrowColumn<unknown>[];
}

const NOTHING_APPENDED: AppendedColumns = { columns: [], values: [] };

/**
 * Projects columns from `table` and `appended`, copying fields for aliased
 * columns. Each output column keeps its source column's metadata, also under
 * an alias. When `program` is provided, repeated projections over the same
 * input field list reuse the output field list.
 */
export function projectInMemoryColumns(
  table: Table,
  columns: readonly { source: number; output: string }[],
  program: InMemoryPlanProgram | null,
  appended: AppendedColumns = NOTHING_APPENDED,
): Table {
  const { schema, children } = table.toArrow();
  const width = children.length;
  const projected = new Array<ArrowColumn<unknown>>(columns.length);
  const carried = new CarriedColumnMeta();
  const names = schema.fields.map((field) => field.name);
  for (let index = 0; index < columns.length; index += 1) {
    const { source, output } = columns[index]!;
    if (source < width) {
      projected[index] = children[source]!;
      carried.carry(table, names[source]!, output);
    } else {
      projected[index] = appended.values[source - width]!;
      carried.carryComputed(table, names, appended.columns[source - width]!, output);
    }
  }
  const build = () => projectedFields(schema.fields, columns, appended);
  const fields = program === null ? build() : program.outputFields(columns, schema.fields, build);
  return Table.fromArrow(
    new ArrowTable({ ...schema, fields }, projected),
    table.meta,
    carried.meta,
  );
}

/**
 * The columns `source` reads from `table`, the input it names, by the input
 * positions its program wrote for the table's schema. A source that only
 * narrows the input returns `table` when it reads every column in input
 * order. Each output column keeps its input column's metadata; when
 * `program` is provided, executions over the same input field list reuse
 * the output field list.
 */
export function projectExternalColumns(
  table: Table,
  source: InMemoryExternalColumns<number>,
  program: InMemoryPlanProgram | null,
): Table {
  const { columns, positions } = source;
  const { schema, children } = table.toArrow();
  if (!source.projects && readsEveryColumn(positions, children.length)) {
    return table;
  }
  const projected = new Array<ArrowColumn<unknown>>(columns.length);
  const carried = new CarriedColumnMeta();
  for (let index = 0; index < columns.length; index += 1) {
    const position = positions[index]!;
    projected[index] = children[position]!;
    carried.carry(table, schema.fields[position]!.name, columns[index]!.output);
  }
  const build = () => externalFields(schema.fields, source);
  const fields = program === null ? build() : program.outputFields(source, schema.fields, build);
  return Table.fromArrow(
    new ArrowTable({ ...schema, fields }, projected),
    table.meta,
    carried.meta,
  );
}

/** Whether `positions` read each of `width` columns once, in order. */
function readsEveryColumn(positions: Int32Array, width: number): boolean {
  if (positions.length !== width) {
    return false;
  }
  for (let index = 0; index < width; index += 1) {
    if (positions[index] !== index) {
      return false;
    }
  }
  return true;
}

function externalFields(
  inputs: readonly Field[],
  source: InMemoryExternalColumns<number>,
): Field[] {
  const { columns, positions } = source;
  const fields = new Array<Field>(columns.length);
  for (let index = 0; index < columns.length; index += 1) {
    const field = inputs[positions[index]!]!;
    const { output } = columns[index]!;
    fields[index] = output === field.name ? field : { ...field, name: output };
  }
  return fields;
}

function projectedFields(
  inputs: readonly Field[],
  columns: readonly { source: number; output: string }[],
  appended: AppendedColumns,
): Field[] {
  const width = inputs.length;
  const fields = new Array<Field>(columns.length);
  for (let index = 0; index < columns.length; index += 1) {
    const column = columns[index]!;
    const { source, output } = column;
    if (source < width) {
      const field = inputs[source]!;
      fields[index] = output === field.name ? field : { ...field, name: output };
    } else {
      // Reuse the computed column's cached field when its name is unchanged.
      // Cache a separate field for an alias across executions of one program.
      const computed = appended.columns[source - width]!;
      fields[index] =
        output === computed.output
          ? inMemoryColumnField(computed)
          : inMemoryField(column, output, computed.type);
    }
  }
  return fields;
}
