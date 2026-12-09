import { describe, expect, it } from 'vitest';
import { dictionary, int32, Type, utf8, type DataType } from '@uwdata/flechette';
import { integerValueType, scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemoryUnionAll } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { concatInMemoryArms } from './in_memory_union.ts';

const UNION: InMemoryUnionAll<number> = {
  arms: [],
  columns: [
    { output: 'n', type: integerValueType(32, true, true) },
    { output: 's', type: scalarValueType('string') },
  ],
};

const arm = (n: (number | null)[], s: string[], strings: DataType = utf8()) =>
  Table.fromArrays({ x: n, y: s }, { types: { x: int32(), y: strings } });

describe('concatInMemoryArms', () => {
  it('reads the arms batches in order under the union names, without a copy', () => {
    const first = arm([1, 2], ['a', 'b']);
    const second = arm([null], ['c']);
    const table = concatInMemoryArms([first, second], UNION);
    expect(table.toRecords()).toEqual([
      { n: 1, s: 'a' },
      { n: 2, s: 'b' },
      { n: null, s: 'c' },
    ]);
    const arrow = table.toArrow();
    expect(arrow.schema.fields.map(({ name, nullable }) => ({ name, nullable }))).toEqual([
      { name: 'n', nullable: true },
      { name: 's', nullable: false },
    ]);
    expect(arrow.children[0]!.data[0]).toBe(first.toArrow().children[0]!.data[0]);
    expect(arrow.children[0]!.data[1]).toBe(second.toArrow().children[0]!.data[0]);
  });

  it('writes the columns again when the arms hold a position in different Arrow types', () => {
    const table = concatInMemoryArms(
      [arm([1], ['a'], dictionary(utf8())), arm([2], ['b']), arm([], [])],
      UNION,
    );
    expect(table.toRecords()).toEqual([
      { n: 1, s: 'a' },
      { n: 2, s: 'b' },
    ]);
    const arrow = table.toArrow();
    expect(arrow.children.map((column) => column.data.length)).toEqual([1, 1]);
    expect(arrow.schema.fields[1]!.type.typeId).toBe(Type.Utf8);
  });
});
