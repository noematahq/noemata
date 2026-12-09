import { describe, expect, test } from 'vitest';
import { Type } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { joinLeftTable } from '@noemata/table/ops/join_left.ts';
import { mapTable } from '@noemata/table/ops/map.ts';
import { nestTable, nestedCellTable } from '@noemata/table/ops/nest.ts';
import { unnestTable } from '@noemata/table/ops/unnest.ts';

function source(): Table {
  return Table.fromArrays({
    sid: ['a', 'a', 'b', 'a'],
    t: [1, 2, 1, 3],
    v: [10, 20, 50, 30],
  });
}

/** Serialize a nested table's records, materializing sub-table cells. */
function serializeNested(table: Table, into: string): Record<string, unknown>[] {
  return table.toRecords().map((row) => ({
    ...row,
    [into]: row[into] instanceof Table ? (row[into] as Table).toRecords() : row[into],
  }));
}

describe('nestTable', () => {
  test('one row per key; sub-table cells read as Tables, in first-row order', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    expect(nested.names).toEqual(['sid', 'series']);
    expect(serializeNested(nested, 'series')).toEqual([
      {
        sid: 'a',
        series: [
          { t: 1, v: 10 },
          { t: 2, v: 20 },
          { t: 3, v: 30 },
        ],
      },
      { sid: 'b', series: [{ t: 1, v: 50 }] },
    ]);
  });

  test('multi-key nest keys on the tuple', () => {
    const table = Table.fromArrays({
      region: ['eu', 'eu', 'us'],
      host: ['h1', 'h1', 'h1'],
      v: [1, 2, 3],
    });
    expect(serializeNested(nestTable(table, ['region', 'host'], 'data'), 'data')).toEqual([
      { region: 'eu', host: 'h1', data: [{ v: 1 }, { v: 2 }] },
      { region: 'us', host: 'h1', data: [{ v: 3 }] },
    ]);
  });

  test('null keys form their own group (GROUP BY semantics)', () => {
    const table = Table.fromArrays({ sid: ['a', null, null], v: [1, 2, 3] });
    expect(serializeNested(nestTable(table, ['sid'], 'data'), 'data')).toEqual([
      { sid: 'a', data: [{ v: 1 }] },
      { sid: null, data: [{ v: 2 }, { v: 3 }] },
    ]);
  });

  test('stamps the table codec + meta sidecar on the into column, keeps key column meta', () => {
    const table = Table.fromArrays(
      { sid: ['a'], v: [1] },
      {
        columnMeta: {
          sid: { title: 'Session' },
          v: { format: 'bytes' },
        },
      },
    );
    const nested = nestTable(table, ['sid'], 'data');
    expect(nested.columnMeta).toEqual({
      sid: { title: 'Session' },
      data: {
        codec: { table: { meta: {}, columnMeta: { v: { format: 'bytes' } } } },
      },
    });
  });

  test('sub-tables restore the sidecar: field codecs decode, formats and meta survive', () => {
    const table = Table.fromArrays(
      { sid: ['a', 'a'], payload: [{ k: 1 }, { k: 2 }], v: [1, 2] },
      { columnMeta: { payload: { codec: 'json' }, v: { format: 'bytes' } } },
    ).withMeta({ label: 'source' });
    const nested = nestTable(table, ['sid'], 'data');

    const sub = nested.toRecords()[0].data as Table;
    expect(sub.meta).toEqual({ label: 'source' });
    expect(sub.columnMeta).toEqual({ payload: { codec: 'json' }, v: { format: 'bytes' } });
    // The json field nests as its physical string and decodes again on read.
    expect(sub.toRecords()).toEqual([
      { payload: { k: 1 }, v: 1 },
      { payload: { k: 2 }, v: 2 },
    ]);
  });

  test('unnest unpack restores the fields’ column meta from the sidecar', () => {
    const table = Table.fromArrays(
      { sid: ['a'], payload: [{ k: 1 }], v: [1] },
      {
        columnMeta: {
          payload: { codec: 'json' },
          v: { format: 'bytes' },
        },
      },
    );
    const unpacked = unnestTable(nestTable(table, ['sid'], 'data'), 'data');
    expect(unpacked.columnMeta).toEqual({ payload: { codec: 'json' }, v: { format: 'bytes' } });
    expect(unpacked.toRecords()).toEqual([{ sid: 'a', payload: { k: 1 }, v: 1 }]);
  });

  test('preserves bigint extraction through nested cells and unnest', () => {
    const table = Table.fromArrays({
      sid: [9007199254740993n, 9007199254740993n],
      value: [9007199254740995n, 9007199254740997n],
    });
    const nested = nestTable(table, ['sid'], 'data');

    expect(serializeNested(nested, 'data')).toEqual([
      {
        sid: 9007199254740993n,
        data: [{ value: 9007199254740995n }, { value: 9007199254740997n }],
      },
    ]);
    expect(unnestTable(nested, 'data').toRecords()).toEqual(table.toRecords());
  });

  test('sub-table cells keep the source column types', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    const sub = nested.toRecords()[0].series as Table;
    expect(sub.fields().map((f) => f.type.typeId)).toEqual(
      source()
        .fields()
        .filter((f) => f.name !== 'sid')
        .map((f) => f.type.typeId),
    );
  });

  test('empty source nests to an empty table with the same shape', () => {
    const empty = source().slice(0, 0);
    const nested = nestTable(empty, ['sid'], 'series');
    expect(nested.names).toEqual(['sid', 'series']);
    expect(nested.numRows).toBe(0);
  });

  test('rejects unknown keys, duplicate keys, key/into collisions, all-key and all-null sources', () => {
    expect(() => nestTable(source(), ['nope'], 'data')).toThrow('no column named "nope"');
    expect(() => nestTable(source(), ['sid', 'sid'], 'data')).toThrow('duplicate key column');
    expect(() => nestTable(source(), ['sid'], 'sid')).toThrow('collides with a key column');
    expect(() => nestTable(Table.fromArrays({ sid: ['a'] }), ['sid'], 'data')).toThrow(
      'no columns to nest',
    );
    expect(() =>
      nestTable(Table.fromArrays({ sid: ['a'], note: [null] }), ['sid'], 'data'),
    ).toThrow('column "note" has no data type');
  });

  test('an unmatched left join reads as a zero-row sub-table, not null', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    const left = Table.fromArrays({ sid: ['a', 'c'], n: [1, 2] });
    const joined = joinLeftTable(left, nested, [['sid', 'sid']]);

    const [matched, unmatched] = joined.toRecords().map((row) => row.series as Table);
    expect(matched.toRecords()).toEqual([
      { t: 1, v: 10 },
      { t: 2, v: 20 },
      { t: 3, v: 30 },
    ]);
    expect(unmatched.names).toEqual(['t', 'v']);
    expect(unmatched.numRows).toBe(0);
  });

  test('unnest unpacks a nested column back to flat columns (the inverse)', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    const unpacked = unnestTable(nested, 'series');
    expect(unpacked.names).toEqual(['sid', 't', 'v']);
    // Source rows in group-major order — nest reorders interleaved keys.
    expect(unpacked.toRecords()).toEqual([
      { sid: 'a', t: 1, v: 10 },
      { sid: 'a', t: 2, v: 20 },
      { sid: 'a', t: 3, v: 30 },
      { sid: 'b', t: 1, v: 50 },
    ]);
    // Element field types come from the struct schema, not re-inference.
    expect(unpacked.fields().map((f) => f.type.typeId)).toEqual(
      source()
        .fields()
        .map((f) => f.type.typeId),
    );
    // The nested column — and its opaque codec tag — are gone entirely.
    expect(unpacked.columnMeta.series).toBeUndefined();
  });

  test('unpack drops rows whose sub-table is empty (unmatched joins) and refuses collisions', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    const left = Table.fromArrays({ sid: ['a', 'c'], n: [1, 2] });
    const joined = joinLeftTable(left, nested, [['sid', 'sid']]);
    expect(unnestTable(joined, 'series').toRecords()).toEqual([
      { sid: 'a', n: 1, t: 1, v: 10 },
      { sid: 'a', n: 1, t: 2, v: 20 },
      { sid: 'a', n: 1, t: 3, v: 30 },
    ]);

    const colliding = joinLeftTable(Table.fromArrays({ sid: ['a'], t: [9] }), nested, [
      ['sid', 'sid'],
    ]);
    expect(() => unnestTable(colliding, 'series')).toThrow(
      'would collide with existing column "t"',
    );
  });

  test('value-rewriting ops refuse a nested column with a clear error', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    expect(() => mapTable(nested, { series: { fn: (row) => row.series } })).toThrow(
      'cannot be rewritten in place — unnest it first',
    );
  });
});

describe('nestedCellTable', () => {
  test('lifts a physical list-of-structs cell; null lifts to zero rows', () => {
    const nested = nestTable(source(), ['sid'], 'series');
    const seriesType = nested.getChild('series').type;
    const physical = nested.getChild('series').toArrow();

    const matched = nestedCellTable(seriesType, physical.at(0));
    expect(matched.names).toEqual(['t', 'v']);
    expect(matched.numRows).toBe(3);

    const absent = nestedCellTable(seriesType, null);
    expect(absent.names).toEqual(['t', 'v']);
    expect(absent.numRows).toBe(0);
  });

  test('rejects a non-list-of-structs type', () => {
    const table = Table.fromArrays({ sid: ['a'] });
    const sidType = table.fields()[0].type;
    expect(() => nestedCellTable(sidType, [])).toThrow('not a list of structs');
    expect(sidType.typeId).not.toBe(Type.Struct);
  });
});
