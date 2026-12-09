import { describe, expect, it } from 'vitest';
import {
  bool,
  columnFromArray,
  decimal,
  dictionary,
  field,
  float64,
  int32,
  int64,
  list,
  map,
  Table as ArrowTable,
  timestamp,
  TimeUnit,
  utf8,
  type DataType,
} from '@uwdata/flechette';
import { stringMapValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { equalInMemorySchemas } from '@noemata/table/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { tableFromIPCBytes, tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';

interface ColumnSpec {
  name: string;
  type: DataType;
  values: unknown[];
  nullable?: boolean;
}

function arrowTable(columns: readonly ColumnSpec[]): ArrowTable {
  return new ArrowTable(
    {
      fields: columns.map(({ name, type, nullable = false }) => field(name, type, nullable)),
      metadata: new Map(),
    },
    columns.map(({ type, values }) => columnFromArray(values, type)),
  );
}

function table(
  columns: readonly ColumnSpec[],
  columnMeta?: Readonly<Record<string, ColumnMeta>>,
): Table {
  return Table.fromArrow(arrowTable(columns), undefined, columnMeta);
}

function serializeSchema(schema: InMemorySchema) {
  return {
    columns: [...schema.columns],
    unorderable: [...schema.unorderable],
    scalar_types: Object.fromEntries(schema.scalar_types),
    opaque_type_ids: Object.fromEntries(schema.opaque_type_ids ?? []),
  };
}

const ROWS: ColumnSpec[] = [
  { name: 'service', type: dictionary(utf8()), values: ['a', 'b'] },
  { name: 'count', type: int64(), values: [1n, 2n] },
  { name: 'rate', type: float64(), values: [0.5, null], nullable: true },
  { name: 'at', type: timestamp(TimeUnit.MILLISECOND, 'UTC'), values: [0, 1] },
  { name: 'tags', type: list(dictionary(utf8())), values: [['x'], []] },
  { name: 'ids', type: list(int64()), values: [[1n], []] },
  { name: 'amount', type: decimal(10, 2, 64), values: [1.5, 2] },
  { name: 'attributes', type: utf8(), values: ['{}', '{"a":1}'] },
];

describe('Table.getSchema', () => {
  it('describes each column by its Arrow type, nullability and codec', () => {
    expect(serializeSchema(table(ROWS, { attributes: { codec: 'json' } }).getSchema())).toEqual({
      columns: ['service', 'count', 'rate', 'at', 'tags', 'ids', 'amount', 'attributes'],
      unorderable: ['tags', 'ids', 'amount'],
      scalar_types: {
        service: { value: { string: {} }, nullable: false },
        count: { value: { integer: { bits: 64, signed: true } }, nullable: false },
        rate: { value: { float: { bits: 64 } }, nullable: true },
        at: { value: { temporal: { unit: 'millisecond' } }, nullable: false },
        tags: {
          value: { list: { element: { value: { string: {} }, nullable: true } } },
          nullable: false,
        },
        attributes: { value: { string: {} }, nullable: false },
      },
      opaque_type_ids: { ids: 12, amount: 7 },
    });
  });

  it('types maps of strings to strings and keeps other maps opaque', () => {
    const schema = table([
      { name: 'attributes', type: map(dictionary(utf8()), utf8()), values: [[['k', null]]] },
      { name: 'labels', type: map(utf8(), field('value', utf8(), false)), values: [[]] },
      { name: 'counts', type: map(utf8(), int32()), values: [[['k', 1]]] },
      { name: 'optional', type: map(utf8(), utf8()), values: [null], nullable: true },
    ]).getSchema();
    expect(serializeSchema(schema)).toEqual({
      columns: ['attributes', 'labels', 'counts', 'optional'],
      unorderable: ['attributes', 'labels', 'counts', 'optional'],
      scalar_types: {
        attributes: {
          value: {
            map: {
              key: { value: { string: {} }, nullable: false },
              value: { value: { string: {} }, nullable: true },
            },
          },
          nullable: false,
        },
        labels: {
          value: {
            map: {
              key: { value: { string: {} }, nullable: false },
              value: { value: { string: {} }, nullable: false },
            },
          },
          nullable: false,
        },
      },
      opaque_type_ids: { counts: 17, optional: 17 },
    });
    expect(schema.scalar_types.get('attributes')).toBe(stringMapValueType(true));
  });

  it('returns one schema for tables whose fields and codecs produce equal schemas', () => {
    const original = table(ROWS, { attributes: { codec: 'json' } });
    const decoded = tableFromIPCBytes(tableToIPCBytes(original));
    const payload = table(
      ROWS.map((column) => (column.name === 'service' ? { ...column, type: utf8() } : column)),
      { attributes: { codec: 'json' } },
    );
    expect({
      decoded: decoded.getSchema() === original.getSchema(),
      sliced: original.slice(0, 1).getSchema() === original.getSchema(),
      rebuilt: table(ROWS, { attributes: { codec: 'json' } }).getSchema() === original.getSchema(),
      dictionaryPayload: payload.getSchema() === original.getSchema(),
    }).toEqual({ decoded: true, sliced: true, rebuilt: true, dictionaryPayload: true });
  });

  it('shares value-type descriptors between different schemas', () => {
    const columns: ColumnSpec[] = [
      { name: 'i', type: int32(), values: [1] },
      { name: 'f', type: float64(), values: [1.5] },
      { name: 's', type: utf8(), values: ['a'] },
      { name: 'b', type: bool(), values: [true] },
      { name: 't', type: timestamp(TimeUnit.MILLISECOND), values: [0] },
      { name: 'z', type: timestamp(TimeUnit.MILLISECOND, 'Europe/Amsterdam'), values: [0] },
      { name: 'l', type: list(utf8()), values: [['a']] },
    ];
    const left = table(columns).getSchema().scalar_types;
    const right = table([...columns, { name: 'x', type: int32(), values: [1] }]).getSchema()
      .scalar_types;
    const nullable = table(columns.map((column) => ({ ...column, nullable: true }))).getSchema()
      .scalar_types;
    expect(
      Object.fromEntries(
        [...left.keys()].map((name) => [
          name,
          {
            shared: left.get(name) === right.get(name),
            nullable: left.get(name) === nullable.get(name),
          },
        ]),
      ),
    ).toEqual({
      i: { shared: true, nullable: false },
      f: { shared: true, nullable: false },
      s: { shared: true, nullable: false },
      b: { shared: true, nullable: false },
      t: { shared: true, nullable: false },
      z: { shared: true, nullable: false },
      l: { shared: true, nullable: false },
    });
  });

  it('returns separate schemas when a column differs in a property the schema reads', () => {
    const base: ColumnSpec[] = [
      { name: 'a', type: int32(), values: [1] },
      { name: 'b', type: timestamp(TimeUnit.MILLISECOND), values: [0] },
    ];
    const schema = table(base).getSchema();
    const variants = {
      nullable: table([{ ...base[0]!, nullable: true }, base[1]!]),
      type: table([{ ...base[0]!, type: int64(), values: [1n] }, base[1]!]),
      timezone: table([base[0]!, { ...base[1]!, type: timestamp(TimeUnit.MILLISECOND, 'CET') }]),
      order: table([base[1]!, base[0]!]),
      name: table([{ ...base[0]!, name: 'a2' }, base[1]!]),
      prefix: table([base[0]!]),
      extended: table([...base, { name: 'c', type: int32(), values: [1] }]),
    };
    expect(
      Object.fromEntries(
        Object.entries(variants).map(([key, variant]) => [key, variant.getSchema() === schema]),
      ),
    ).toEqual({
      nullable: false,
      type: false,
      timezone: false,
      order: false,
      name: false,
      prefix: false,
      extended: false,
    });
    expect(table(base).getSchema()).toBe(schema);
  });

  it('keeps list columns, which cannot be ordered, apart from dictionaries of lists', () => {
    const lists = table([{ name: 'l', type: list(utf8()), values: [['a']] }]).getSchema();
    const dictionaries = table([
      { name: 'l', type: dictionary(list(utf8())), values: [['a']] },
    ]).getSchema();
    expect({
      lists: [...lists.unorderable],
      dictionaries: [...dictionaries.unorderable],
    }).toEqual({ lists: ['l'], dictionaries: [] });
  });

  it('keeps schemas with different column names separate', () => {
    const left = table([
      { name: 'ab', type: int32(), values: [1] },
      { name: 'c', type: int32(), values: [1] },
    ]);
    const right = table([
      { name: 'a', type: int32(), values: [1] },
      { name: 'bc', type: int32(), values: [1] },
    ]);
    left.getSchema();
    expect([...right.getSchema().columns]).toEqual(['a', 'bc']);
  });
});

describe('equalInMemorySchemas', () => {
  it('compares two schemas by their columns, column order, and types', () => {
    const dictionaryOfLists: ColumnSpec = {
      name: 'l',
      type: dictionary(list(utf8())),
      values: [['a']],
    };
    const ints: ColumnSpec = { name: 'n', type: int32(), values: [1] };
    const floats: ColumnSpec = { name: 'n', type: float64(), values: [1] };
    const schema = (columns: readonly ColumnSpec[]) => table(columns).getSchema();
    const first = schema([dictionaryOfLists, ints]);
    // A dictionary of lists gets a new descriptor, so every table with one gets a new schema.
    const second = schema([dictionaryOfLists, ints]);
    expect({
      same: first === second,
      equal: equalInMemorySchemas(first, second),
      reordered: equalInMemorySchemas(first, schema([ints, dictionaryOfLists])),
      retyped: equalInMemorySchemas(first, schema([dictionaryOfLists, floats])),
      narrowed: equalInMemorySchemas(first, schema([dictionaryOfLists])),
    }).toEqual({ same: false, equal: true, reordered: false, retyped: false, narrowed: false });
  });
});
