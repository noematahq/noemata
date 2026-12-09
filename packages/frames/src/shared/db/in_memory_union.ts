import {
  Column as ArrowColumn,
  Table as ArrowTable,
  type Batch,
  type DataType,
  type Field,
} from '@uwdata/flechette';
import isEqual from 'lodash-es/isEqual.js';
import type { InMemoryUnionAll } from '@noemata/sql/plan/query_plan.ts';
import { sameArrowType } from '@noemata/table/arrow_schema_layout.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import { CarriedColumnMeta } from './in_memory_column_meta.ts';
import { inMemoryField } from './in_memory_arrow_type.ts';

/**
 * The rows of `arms`, in order, under the union's column names. When every
 * arm holds a position's column in one Arrow type, the output column reads
 * the arms' batches without a copy. Otherwise, such as for a dictionary
 * beside plain strings, every column is written again in the union's types,
 * so the output's record batches stay aligned.
 */
export function concatInMemoryArms(arms: readonly Table[], union: InMemoryUnionAll<number>): Table {
  const { columns } = union;
  const children = arms.map((arm) => arm.toArrow().children);
  const shared = new Array<DataType | null>(columns.length);
  let copies = false;
  for (let position = 0; position < columns.length; position++) {
    const type = children[0]![position]!.type;
    const same = children.every((arm) => sameArrowType(arm[position]!.type, type));
    shared[position] = same ? type : null;
    copies ||= !same;
  }
  const fields = new Array<Field>(columns.length);
  const values = new Array<ArrowColumn<unknown>>(columns.length);
  for (let position = 0; position < columns.length; position++) {
    const column = columns[position]!;
    const type = shared[position];
    if (!copies && type !== null && type !== undefined) {
      const batches: Batch<unknown>[] = [];
      for (const arm of children) {
        batches.push(...arm[position]!.data);
      }
      values[position] = new ArrowColumn(batches, type);
      fields[position] = { ...inMemoryField(column, column.output, column.type), type };
    } else {
      values[position] = writtenColumn(children, position, column.type);
      fields[position] = inMemoryField(column, column.output, column.type);
    }
  }
  return Table.fromArrow(
    new ArrowTable({ fields, metadata: new Map() }, values),
    undefined,
    unionColumnMeta(arms, columns),
  );
}

/**
 * Returns metadata for a union column when every arm has equal metadata at
 * that position.
 */
function unionColumnMeta(
  arms: readonly Table[],
  columns: InMemoryUnionAll<number>['columns'],
): Record<string, ColumnMeta> | undefined {
  const [first, ...rest] = arms;
  if (first === undefined) {
    return undefined;
  }
  const carried = new CarriedColumnMeta();
  const armNames = arms.map((arm) => arm.names);
  columns.forEach(({ output }, position) => {
    const name = armNames[0]![position]!;
    const meta = first.columnMeta[name];
    const agrees = rest.every((arm, index) =>
      isEqual(arm.columnMeta[armNames[index + 1]![position]!], meta),
    );
    if (agrees) {
      carried.carry(first, name, output);
    }
  });
  return carried.meta;
}

/** The cells of every arm's column at `position`, written in `type`. */
function writtenColumn(
  children: readonly (readonly ArrowColumn<unknown>[])[],
  position: number,
  type: InMemoryUnionAll<number>['columns'][number]['type'],
): ArrowColumn<unknown> {
  let rows = 0;
  for (const arm of children) {
    rows += arm[position]!.length;
  }
  const writer = inMemoryColumnWriter(type, rows);
  for (const arm of children) {
    const column = arm[position]!;
    for (let row = 0; row < column.length; row++) {
      writer.add(column.at(row));
    }
  }
  return writer.finish();
}
