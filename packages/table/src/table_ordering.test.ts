import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { tableFromIPCBytes, tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';

const BY_A_B: readonly TableOrderKey[] = [
  { column: 'a', direction: 'asc' },
  { column: 'b', direction: 'desc', nulls: 'last' },
];

/** A table of three rows declared sorted by `a` ascending, then `b` descending. */
const sorted = () =>
  Table.fromArrays({ a: [1, 2, 2], b: [9, 8, 7], c: ['x', 'y', 'z'] }).withOrdering(BY_A_B);

describe('Table.ordering', () => {
  test('operators that keep the row order keep the ordering', () => {
    const table = sorted();
    expect({
      filter: table.filter((row) => row.c !== 'y').ordering,
      slice: table.slice(1).ordering,
      dedupe: table.dedupe(['a']).ordering,
      take: table.take([0, 2, 2]).ordering,
      derive: table.derive({ d: { fn: () => 1 } }).ordering,
      withTimeContext: table.withTimeContext(undefined).ordering,
      withColumnMeta: table.withColumnMeta({ c: { label: 'C' } }).ordering,
      ipc: tableFromIPCBytes(tableToIPCBytes(table)).ordering,
    }).toEqual({
      filter: BY_A_B,
      slice: BY_A_B,
      dedupe: BY_A_B,
      take: BY_A_B,
      derive: BY_A_B,
      withTimeContext: BY_A_B,
      withColumnMeta: BY_A_B,
      ipc: BY_A_B,
    });
  });

  test('a projection, rename, or map keeps the keys before the first column it drops or replaces', () => {
    const table = sorted();
    expect({
      selectKept: table.select(['b', 'a']).ordering,
      selectDropped: table.select(['a', 'c']).ordering,
      rename: table.rename({ b: 'bb' }).ordering,
      map: table.map({ b: { fn: () => 0 } }).ordering,
    }).toEqual({
      selectKept: BY_A_B,
      selectDropped: [BY_A_B[0]],
      rename: [BY_A_B[0], { ...BY_A_B[1], column: 'bb' }],
      map: [BY_A_B[0]],
    });
  });

  test('operators that reorder rows or build a new table drop the ordering', () => {
    const table = sorted();
    const other = Table.fromArrays({ a: [2, 1], e: [true, false] });
    expect({
      take: table.take([2, 0]).ordering,
      takeOutOfRange: table.take([0, 5]).ordering,
      cross: table.cross(Table.fromArrays({ e: [1] })).ordering,
      joinLeft: table.joinLeft(other, [['a', 'a']]).ordering,
      fromMeta: Table.fromArrays({ a: [2, 1] }).withMeta(table.meta).ordering,
    }).toEqual({ take: [], takeOutOfRange: [], cross: [], joinLeft: [], fromMeta: [] });
  });

  test('orderby replaces the ordering with its keys', () => {
    expect(sorted().orderby([{ column: 'c', direction: 'desc' }]).ordering).toEqual([
      { column: 'c', direction: 'desc', nulls: 'last' },
    ]);
  });
});
