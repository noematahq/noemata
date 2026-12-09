import { describe, expect, test } from 'vitest';
import {
  columnFromArray,
  dictionary,
  field,
  int32,
  int64,
  struct,
  Table as ArrowTable,
  tableFromColumns,
  Type,
  utf8,
} from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';

/**
 * `takeColumns` reads its cells one way when the take is selective and
 * another when it repeats rows (see `gatherValues`), so each case is
 * exercised on both sides of that threshold.
 */
describe('takeColumns, via Table.take', () => {
  const source = Table.fromArrays({ k: ['a', 'b', 'c', 'd'], v: [1, 2, 3, 4] });

  test('selects fewer rows than the source holds', () => {
    expect([...source.take([2, 0])]).toEqual([
      { k: 'c', v: 3 },
      { k: 'a', v: 1 },
    ]);
  });

  test('selects exactly as many rows as the source holds', () => {
    expect([...source.take([3, 2, 1, 0])]).toEqual([
      { k: 'd', v: 4 },
      { k: 'c', v: 3 },
      { k: 'b', v: 2 },
      { k: 'a', v: 1 },
    ]);
  });

  test('repeats rows to produce more rows than the source holds', () => {
    expect([...source.take([0, 0, 1, 1, 0])]).toEqual([
      { k: 'a', v: 1 },
      { k: 'a', v: 1 },
      { k: 'b', v: 2 },
      { k: 'b', v: 2 },
      { k: 'a', v: 1 },
    ]);
  });

  test('reads an out-of-range index as a null cell, either side of the threshold', () => {
    expect([...source.take([9])]).toEqual([{ k: null, v: null }]);
    expect([...source.take([0, 1, 2, 3, 9])]).toEqual([
      { k: 'a', v: 1 },
      { k: 'b', v: 2 },
      { k: 'c', v: 3 },
      { k: 'd', v: 4 },
      { k: null, v: null },
    ]);
  });

  test('keeps a dictionary column dictionary-encoded', () => {
    const dict = Table.fromArrow(
      tableFromColumns([
        ['k', columnFromArray(['a', 'b', 'a'], dictionary(utf8(), int32()))],
        ['v', columnFromArray([1, 2, 3])],
      ]),
    );
    const taken = dict.take([2, 1, 0, 0]);
    expect(taken.getChild('k').type.typeId).toBe(Type.Dictionary);
    expect([...taken.getChild('k')]).toEqual(['a', 'b', 'a', 'a']);
  });
});

test('preserves bigint extraction through empty, nullable, and repeated takes', () => {
  const source = Table.fromArrays({ n: [9007199254740993n, null] });
  expect(source.take([1, 0, 0]).toRecords()).toEqual([
    { n: null },
    { n: 9007199254740993n },
    { n: 9007199254740993n },
  ]);
  expect(source.take([1]).toRecords()).toEqual([{ n: null }]);
  expect(source.take([]).toRecords()).toEqual([]);
});

test('preserves bigint extraction inside nested columns', () => {
  const source = Table.fromArrays(
    { pair: [{ foreground: 9007199254740993n, background: 9007199254740991n }] },
    {
      types: {
        pair: struct([field('foreground', int64()), field('background', int64())]),
      },
    },
  );

  expect(source.take([0]).getChild('pair').raw(0)).toEqual({
    foreground: 9007199254740993n,
    background: 9007199254740991n,
  });
});

describe('take schema nullability', () => {
  const data = Table.fromArrays({ required: [1, 2], optional: [null, 3] });
  const arrow = data.toArrow();
  const schema = {
    ...arrow.schema,
    metadata: new Map([['source', 'take-test']]),
    fields: arrow.schema.fields.map((field) => ({
      ...field,
      nullable: field.name === 'optional',
      metadata: new Map([['label', field.name]]),
    })),
  };
  const source = Table.fromArrow(new ArrowTable(schema, arrow.children));

  test.each([{ indices: [0] }, { indices: [1, 0, 1] }, { indices: [] }])(
    'preserves the schema for valid indices $indices',
    ({ indices }) => {
      expect(source.take(indices).toArrow().schema).toEqual(schema);
    },
  );

  test.each([
    { indices: [-1], rows: [{ required: null, optional: null }] },
    { indices: [2], rows: [{ required: null, optional: null }] },
    {
      indices: [0, 1, 0, 2],
      rows: [
        { required: 1, optional: null },
        { required: 2, optional: 3 },
        { required: 1, optional: null },
        { required: null, optional: null },
      ],
    },
    {
      indices: [-1, 0],
      rows: [
        { required: null, optional: null },
        { required: 1, optional: null },
      ],
    },
  ])('makes fields nullable when indices $indices introduce null rows', ({ indices, rows }) => {
    const result = source.take(indices);
    expect({ rows: result.toRecords(), schema: result.toArrow().schema }).toEqual({
      rows,
      schema: { ...schema, fields: schema.fields.map((field) => ({ ...field, nullable: true })) },
    });
    expect(source.toArrow().schema).toEqual(schema);
  });

  test('makes an empty source nullable only when a row is requested', () => {
    const empty = source.take([]);
    expect(empty.take([]).toArrow().schema).toEqual(schema);
    expect(
      empty
        .take([0])
        .toArrow()
        .schema.fields.map(({ nullable }) => nullable),
    ).toEqual([true, true]);
    expect(empty.take([0]).toRecords()).toEqual([{ required: null, optional: null }]);
  });
});
