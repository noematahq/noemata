import { describe, expect, it } from 'vitest';
import {
  columnFromArray,
  dictionary,
  field,
  int32,
  int64,
  list,
  Table as ArrowTable,
  utf8,
} from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

/** A Dictionary(Utf8) column mirrors ClickHouse `LowCardinality(String)` on the wire. */
function dictionaryTable(names: string[], values: number[]): Table {
  const arrow = new ArrowTable(
    {
      fields: [field('name', dictionary(utf8()), false), field('v', int32(), false)],
      metadata: new Map(),
    },
    [columnFromArray(names, dictionary(utf8())), columnFromArray(values, int32())],
  );
  return Table.fromArrow(arrow);
}

describe('inMemorySchemas classifies Dictionary columns by their payload type', () => {
  it('reads a Dictionary(Utf8) column as string', () => {
    const table = dictionaryTable(['a', 'b'], [1, 2]);
    const schemas = inMemorySchemas(new Map([['t', table]]));
    const schema = schemas.get('t')!;
    expect(schema.scalar_types.get('name')).toEqual({ value: { string: {} }, nullable: false });
    expect(schema.scalar_types.get('v')).toEqual({
      value: { integer: { bits: 32, signed: true } },
      nullable: false,
    });
  });

  it('reads a list of Dictionary(Utf8) elements as a list of strings', () => {
    // ClickHouse sends `Array(LowCardinality(String))` this way.
    const type = list(dictionary(utf8()));
    const table = Table.fromArrow(
      new ArrowTable({ fields: [field('events', type, false)], metadata: new Map() }, [
        columnFromArray([['added', 'removed'], ['added']], type),
      ]),
    );
    expect(
      inMemorySchemas(new Map([['t', table]]))
        .get('t')!
        .scalar_types.get('events'),
    ).toEqual({
      value: { list: { element: { value: { string: {} }, nullable: true } } },
      nullable: false,
    });
    expect(table.toRecords().map((row) => row.events)).toEqual([['added', 'removed'], ['added']]);
  });

  it('reads Dictionary(Utf8) column cells as their decoded strings', () => {
    const table = dictionaryTable(['a', 'b', 'a'], [1, 2, 3]);
    expect(table.toRecords().map((r) => r.name)).toEqual(['a', 'b', 'a']);
  });

  it('reads a Dictionary(Int64) column as bigint via `useBigInt` on the payload', () => {
    // Regression: previously `batchType(payload, {useBigInt})` was
    // compared against the actual batch class, which is always
    // `DictionaryBatch` for a dictionary column, so `Dictionary(Int64)`
    // silently stayed opaque and refused every scalar plan that read it.
    const values = [10n, 20n, 30n];
    const arrow = new ArrowTable(
      {
        fields: [field('n', dictionary(int64()), false)],
        metadata: new Map(),
      },
      [columnFromArray(values, dictionary(int64()), { useBigInt: true })],
    );
    const table = Table.fromArrow(arrow);
    const schemas = inMemorySchemas(new Map([['t', table]]));
    expect(table.toRecords()).toEqual([{ n: 10n }, { n: 20n }, { n: 30n }]);
    expect(schemas.get('t')!.scalar_types.get('n')).toEqual({
      value: { integer: { bits: 64, signed: true } },
      nullable: false,
    });
  });

  it('classifies a Dictionary(Nullable(Utf8)) column as nullable string', () => {
    const arrow = new ArrowTable(
      {
        fields: [field('name', dictionary(utf8()), true)],
        metadata: new Map(),
      },
      [columnFromArray(['a', null, 'b'], dictionary(utf8()))],
    );
    const table = Table.fromArrow(arrow);
    const schemas = inMemorySchemas(new Map([['t', table]]));
    expect(schemas.get('t')!.scalar_types.get('name')).toEqual({
      value: { string: {} },
      nullable: true,
    });
  });

  it('Table.getSchema() memoizes so repeat calls return the same descriptor', () => {
    const table = dictionaryTable(['a', 'b'], [1, 2]);
    const first = table.getSchema();
    const second = table.getSchema();
    // Same reference: subsequent plans over the same table skip the
    // Arrow-field scan and reuse this descriptor.
    expect(second).toBe(first);
  });
});
