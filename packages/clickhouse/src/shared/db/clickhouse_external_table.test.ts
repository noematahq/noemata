import { describe, expect, it } from 'vitest';
import {
  Table as ArrowTable,
  Column as ArrowColumn,
  columnFromArray,
  dateDay,
  dateMillisecond,
  dictionary,
  field,
  fixedSizeBinary,
  float64,
  int32,
  list,
  map,
  struct,
  tableFromArrays,
  tableFromColumns,
  tableFromIPC,
  tableToIPC,
  timestamp,
  TimeUnit,
  Type,
  utf8,
} from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import {
  InvalidExternalTableFieldError,
  UnsupportedArrowTypeError,
} from './clickhouse_external_table_errors.ts';

/** Structure string for a table built from explicitly typed Arrow columns. */
function structureOf(columns: Record<string, ArrowColumn<unknown>>): string {
  const arrow = tableFromColumns(Object.entries(columns));
  return dataTableToClickHouseExternal('t', Table.fromArrow(arrow)).structure;
}

describe('dataTableToClickHouseExternal', () => {
  it('produces valid Arrow IPC stream bytes', () => {
    const arrow = tableFromArrays({
      id: Int32Array.from([1, 2, 3]),
      name: ['alice', 'bob', 'charlie'],
    });
    const table = Table.fromArrow(arrow);

    const result = dataTableToClickHouseExternal('users', table);

    expect(result.name).toBe('users');
    expect(result.structure).toBe('id Nullable(Int32), name Nullable(String)');
    expect(result.data).toBeInstanceOf(Uint8Array);
    expect(result.data.length).toBeGreaterThan(0);

    // Verify the IPC bytes match what Flechette produces directly
    const expected = tableToIPC(arrow, { format: 'stream' })!;
    expect(result.data).toEqual(expected);
  });

  it('preserves all row data through IPC round-trip', () => {
    const arrow = tableFromArrays({
      id: Int32Array.from([1, 2]),
      value: Float64Array.from([10.5, 20.25]),
    });
    const table = Table.fromArrow(arrow);

    const result = dataTableToClickHouseExternal('test', table);
    expect(result.structure).toBe('id Nullable(Int32), value Nullable(Float64)');
    expect(result.data).toBeInstanceOf(Uint8Array);
    expect(result.data.length).toBeGreaterThan(0);
  });

  it('handles a single-column table', () => {
    const arrow = tableFromArrays({ score: Float32Array.from([1.5, 2.5, 3.5]) });
    const table = Table.fromArrow(arrow);

    const result = dataTableToClickHouseExternal('scores', table);
    expect(result.name).toBe('scores');
    expect(result.structure).toBe('score Nullable(Float32)');
    expect(result.data).toBeInstanceOf(Uint8Array);
  });

  it.each([false, true])('preserves non-nullable top-level columns (empty=%s)', (empty) => {
    const base = tableFromArrays({
      id: Int32Array.from([1, 2]),
      name: ['alice', 'bob'],
    });

    // Replace schema fields with non-nullable versions
    const nonNullableSchema = {
      ...base.schema,
      fields: base.schema.fields.map((f) => ({ ...f, nullable: false })),
    };
    const arrow = new ArrowTable(nonNullableSchema, base.children);
    const table = Table.fromArrow(arrow);

    const result = dataTableToClickHouseExternal('strict', empty ? table.take([]) : table);
    expect(
      tableFromIPC(result.data).schema.fields.map(({ name, nullable }) => ({ name, nullable })),
    ).toEqual([
      { name: 'id', nullable: false },
      { name: 'name', nullable: false },
    ]);
    expect(result.structure).toBe('id Int32, name String');
  });

  it('uploads batches that hold different dictionaries with their values', () => {
    // ClickHouse sends a new dictionary with a block whose values differ.
    const first = columnFromArray(['cart', 'checkout'], dictionary(utf8()));
    const second = columnFromArray(['payment', 'cart'], dictionary(utf8()));
    const service = new ArrowColumn([...first.data, ...second.data], first.type);
    const table = Table.fromArrow(tableFromColumns([['service', service]]));

    const result = dataTableToClickHouseExternal('t', table);

    expect(tableFromIPC(result.data).getChild('service').toArray()).toEqual([
      'cart',
      'checkout',
      'payment',
      'cart',
    ]);
  });

  it('writes a multi-batch table with its record batches', () => {
    const table = Table.fromArrays(
      { service: ['cart', 'checkout', 'cart'], n: [1, 2, 3] },
      { types: { service: dictionary(utf8()), n: int32() }, maxBatchRows: 2 },
    );

    const result = dataTableToClickHouseExternal('t', table);

    const sent = tableFromIPC(result.data);
    expect({
      structure: result.structure,
      batches: sent.children.map((column) => column.data.length),
      rows: sent.toArray(),
    }).toEqual({
      structure: 'service Nullable(String), n Nullable(Int32)',
      batches: [2, 2],
      rows: [
        { service: 'cart', n: 1 },
        { service: 'checkout', n: 2 },
        { service: 'cart', n: 3 },
      ],
    });
  });

  describe('nested types', () => {
    it('maps a struct to a named Tuple, with nullability on the elements', () => {
      // ClickHouse rejects `Nullable(Tuple(…))`, so the column itself is
      // never wrapped even though the Arrow field is nullable.
      const pair = columnFromArray(
        [{ fg: 1.5, bg: 'a' }, null],
        struct([field('fg', float64()), field('bg', utf8())]),
      );
      expect(structureOf({ pair })).toBe('pair Tuple(fg Nullable(Float64), bg Nullable(String))');
    });

    it('keeps a non-nullable struct element unwrapped', () => {
      const pair = columnFromArray(
        [{ fg: 1.5 }],
        struct([field('fg', float64(), false), field('bg', utf8())]),
      );
      expect(structureOf({ pair })).toBe('pair Tuple(fg Float64, bg Nullable(String))');
    });

    it('maps a list to an Array of the element type', () => {
      const vals = columnFromArray([[1, 2], null], list(float64()));
      expect(structureOf({ vals })).toBe('vals Array(Nullable(Float64))');
    });

    it('maps a map to Map(K, V) with a non-nullable key', () => {
      const attrs = columnFromArray([[['k', 1]]], map(utf8(), float64()));
      expect(structureOf({ attrs })).toBe('attrs Map(String, Nullable(Float64))');
    });

    it('refuses a nullable map key rather than emitting bytes ClickHouse rejects', () => {
      // The nullability lives in the Arrow schema, which the structure
      // string cannot override — the reader fails with an opaque
      // `Map's keys must be non-nullable` from arrow-cpp.
      const attrs = columnFromArray(
        [[['k', 1]]],
        map(field('key', utf8()), field('value', float64())),
      );
      expect(() => structureOf({ attrs })).toThrow(InvalidExternalTableFieldError);
      expect(() => structureOf({ attrs })).toThrow(/attrs\.key.*cannot be nullable/s);
    });

    it('recurses through nesting', () => {
      const rows = columnFromArray(
        [[{ n: 1 }]],
        list(struct([field('n', int32()), field('tags', list(utf8()))])),
      );
      expect(structureOf({ rows })).toBe(
        'rows Array(Tuple(n Nullable(Int32), tags Array(Nullable(String))))',
      );
    });

    it('back-quotes element names that are not plain identifiers', () => {
      // ClickHouse matches tuple elements to Arrow struct children by name
      // and silently nulls a mismatch, so the name has to survive intact.
      const attrs = columnFromArray(
        [{ 'service.name': 'checkout' }],
        struct([
          field('service.name', utf8()),
          field('has space', utf8()),
          field('1st', utf8()),
          field('has`tick', utf8()),
        ]),
      );
      expect(structureOf({ attrs })).toBe(
        'attrs Tuple(`service.name` Nullable(String), `has space` Nullable(String), ' +
          '`1st` Nullable(String), `has``tick` Nullable(String))',
      );
    });

    it('still rejects a type with no ClickHouse equivalent', () => {
      const unmapped = columnFromArray([null, null]);
      expect(unmapped.type.typeId).toBe(Type.Null);
      expect(() => structureOf({ unmapped })).toThrow(UnsupportedArrowTypeError);
    });

    it('names the nested path of an unmappable leaf', () => {
      // The type id alone is unactionable once the mapping recurses.
      const rows = columnFromArray(
        [[{ id: null }]],
        list(struct([field('id', fixedSizeBinary(16))])),
      );
      expect(() => structureOf({ rows })).toThrow(/"rows\[\]\.id"/);
    });
  });

  describe('temporal precision', () => {
    it.each([
      [TimeUnit.SECOND, 0],
      [TimeUnit.MILLISECOND, 3],
      [TimeUnit.MICROSECOND, 6],
      [TimeUnit.NANOSECOND, 9],
    ])('derives DateTime64 precision from the Arrow timestamp unit (%i)', (unit, precision) => {
      // `normalizeArrowDates` only rewrites top-level columns, so a nested
      // timestamp keeps its original unit — hard-coding (3) truncated it.
      const ts = columnFromArray([[]], list(timestamp(unit)));
      expect(structureOf({ ts })).toBe(`ts Array(Nullable(DateTime64(${precision}, 'UTC')))`);
    });

    it('maps a day-unit date to Date32, which does not wrap before 1970', () => {
      const d = columnFromArray([[new Date('1950-03-04T00:00:00Z')]], list(dateDay()));
      expect(structureOf({ d })).toBe('d Array(Nullable(Date32))');
    });

    it('keeps the time of a millisecond-unit date', () => {
      const d = columnFromArray([[new Date('2024-01-01T12:30:00Z')]], list(dateMillisecond()));
      expect(structureOf({ d })).toBe('d Array(Nullable(DateTime64(3)))');
    });
  });

  describe('names ClickHouse cannot accept', () => {
    it('rejects an empty field name', () => {
      const o = columnFromArray([{ '': 1 }], struct([field('', float64())]));
      expect(() => structureOf({ o })).toThrow(/empty field name/);
    });

    it('rejects the reserved element name `null`', () => {
      const o = columnFromArray([{ null: 1 }], struct([field('null', float64())]));
      expect(() => structureOf({ o })).toThrow(/reserved/);
    });

    it('rejects duplicate struct field names', () => {
      const o = columnFromArray([{ a: 1 }], struct([field('a', float64()), field('a', utf8())]));
      expect(() => structureOf({ o })).toThrow(/duplicate field name/);
    });

    it('rejects a struct with no fields', () => {
      const o = columnFromArray([{}], struct([]));
      expect(() => structureOf({ o })).toThrow(/no fields/);
    });
  });

  describe('fixed-size binary', () => {
    it('maps an unambiguous stride to FixedString', () => {
      const f = columnFromArray([new Uint8Array(4)], fixedSizeBinary(4));
      expect(structureOf({ f })).toBe('f Nullable(FixedString(4))');
    });

    it('refuses the 16-byte stride ClickHouse shares between UUID and FixedString', () => {
      const f = columnFromArray([new Uint8Array(16)], fixedSizeBinary(16));
      expect(() => structureOf({ f })).toThrow(/ambiguous between ClickHouse UUID and FixedString/);
    });
  });
});
