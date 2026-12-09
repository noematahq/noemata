import {
  Column as ArrowColumn,
  bool,
  columnFromArray,
  dictionary,
  float64,
  int64,
  list,
  tableFromColumns,
  timestamp,
  TimeUnit,
  uint64,
  utf8,
} from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { databaseSource } from '@noemata/table/table_source.ts';
import { tableAsDecoded, tableFromIPCBytes, tableToIPCBytes } from '@noemata/table/table_ipc.ts';

/**
 * A field type without dictionary ids. Flechette's writer numbers each
 * dictionary when it encodes a table, so a decoded dictionary type carries an
 * id where a constructed one has the default `-1`. Only the IPC writer and
 * reader use the id.
 */
function withoutDictionaryIds(type: unknown): unknown {
  if (typeof type !== 'object' || type === null) {
    return type;
  }
  return Object.fromEntries(
    Object.entries(type)
      .filter(([key]) => !(key === 'id' && 'dictionary' in type))
      .map(([key, value]) => [key, withoutDictionaryIds(value)]),
  );
}

/** The fields, rows, metadata, and IPC bytes of a table. */
function serializeTable(table: Table) {
  return {
    fields: table.fields().map(({ name, type }) => ({ name, type: withoutDictionaryIds(type) })),
    rows: table.toRecords(),
    meta: table.meta,
    columnMeta: table.columnMeta,
    ipc: tableToIPCBytes(table),
  };
}

/** Asserts that {@link tableAsDecoded} returns what an IPC round trip returns. */
function expectSameAsDecoded(table: Table): void {
  expect(serializeTable(tableAsDecoded(table))).toEqual(
    serializeTable(tableFromIPCBytes(tableToIPCBytes(table))),
  );
}

/** One column whose batches were built separately, so each holds its own dictionary. */
function batchesWithOwnDictionaries(...batches: string[][]): ArrowColumn<unknown> {
  const columns = batches.map((values) => columnFromArray(values, dictionary(utf8())));
  return new ArrowColumn(
    columns.flatMap((column) => column.data),
    columns[0]!.type,
  );
}

describe('tableAsDecoded', () => {
  test('matches the round trip for primitive columns with nulls', () => {
    expectSameAsDecoded(
      Table.fromArrays({
        service: ['checkout', null, 'cart'],
        rate: [0.5, Number.NaN, null],
        firing: [true, false, null],
      }),
    );
  });

  test('matches the round trip for 64-bit integers, timestamps, and lists', () => {
    const arrow = tableFromColumns([
      ['count', columnFromArray([1n, null, 2n ** 62n], int64(), { useBigInt: true })],
      ['total', columnFromArray([2n ** 64n - 1n, 0n, null], uint64(), { useBigInt: true })],
      ['at', columnFromArray([1_700_000_000_000, null, 0], timestamp(TimeUnit.MILLISECOND, 'UTC'))],
      ['values', columnFromArray([[1, 2], null, []], list(float64()))],
      ['flag', columnFromArray([true, null, false], bool())],
    ]);
    expectSameAsDecoded(Table.fromArrow(arrow));
  });

  test('matches the round trip for a dictionary column', () => {
    const service = columnFromArray(['cart', 'checkout', 'cart'], dictionary(utf8()));
    expectSameAsDecoded(Table.fromArrow(tableFromColumns([['service', service]])));
  });

  test('matches the round trip for dictionary batches the encoder rebuilds', () => {
    const service = batchesWithOwnDictionaries(['cart', 'checkout'], ['payment', 'cart']);
    expectSameAsDecoded(Table.fromArrow(tableFromColumns([['service', service]])));
  });

  test('passes metadata through JSON, as the IPC stream stores it', () => {
    const inputs = Table.fromArrays({ n: [1] }).withSource(
      databaseSource({ text: 'SELECT 1', executed: 'SELECT 1' }),
    );
    const table = Table.fromArrays({ Timestamp: [1_700_000_000_000], value: [1] })
      .withColumnMeta({ value: { format: 'percent', label: 'Error rate' } })
      .withSource(
        databaseSource({
          text: 'SELECT * FROM inputs',
          executed: 'SELECT * FROM inputs',
          inputs: new Map([['inputs', inputs.source!]]),
        }),
      )
      .withTimeContext({
        window: { start: 1_699_999_000_000, end: 1_700_000_000_000 },
        effective: { start: 1_699_999_000_000, end: 1_700_000_000_000 },
        shiftMs: 0,
        timezone: 'UTC',
        timestampColumn: 'Timestamp',
      });
    expectSameAsDecoded(table);
    expect(tableAsDecoded(table).toArrow().children).toEqual(table.toArrow().children);
  });

  test('matches the round trip for an empty table', () => {
    expectSameAsDecoded(Table.fromArrays({ service: [] as string[] }));
  });
});

test('leaves no stored metadata text on the decoded Arrow schema', () => {
  const table = Table.fromArrays({ value: [1] }).withMeta({ incomplete: true });
  const decoded = tableFromIPCBytes(tableToIPCBytes(table));
  expect({ meta: decoded.meta, schemaMetadata: decoded.toArrow().schema.metadata }).toEqual({
    meta: { incomplete: true },
    schemaMetadata: null,
  });
});
