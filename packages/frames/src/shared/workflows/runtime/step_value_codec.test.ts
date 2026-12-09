import { tableFromColumns } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { Table } from '@noemata/table/table.ts';
import { tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import { inMemoryColumnWriter } from '../../db/in_memory_column_writer.ts';
import { exportedRunState } from './run_pipeline.ts';
import {
  decodeStepValue,
  encodeStagedStepValue,
  encodeStepValue,
  settledStepValue,
} from './step_value_codec.ts';

/** A table of one column per planned type, built the way in-memory plans build results. */
function inMemoryResult(columns: Record<string, [InMemoryValueType, unknown[]]>): Table {
  return Table.fromArrow(
    tableFromColumns(
      Object.entries(columns).map(([name, [type, cells]]) => {
        const writer = inMemoryColumnWriter(type, cells.length);
        for (const cell of cells) {
          writer.add(cell);
        }
        return [name, writer.finish()];
      }),
    ),
  );
}

/** The rows, metadata, and IPC bytes of a step value that holds a table. */
function serializeTableValue(value: unknown) {
  if (!(value instanceof Table)) {
    throw new Error('expected a table');
  }
  return {
    rows: value.toRecords(),
    meta: value.meta,
    columnMeta: value.columnMeta,
    ipc: tableToIPCBytes(value),
  };
}

describe('encodeStagedStepValue', () => {
  test('builds the dual checkpoint and decodes back to the bare value', () => {
    const output = Table.fromArrays({ service: ['checkout'], level: ['critical'] });
    const encoded = encodeStagedStepValue(
      { 'noemata.alert': { set: Table.fromArrays({ service: ['checkout'] }) } },
      encodeStepValue(output),
    );
    if (!('entries' in encoded)) {
      throw new Error('expected the dual { entries, value } form');
    }
    const staged = encoded.entries['noemata.alert']!;
    if (!('table' in staged)) {
      throw new Error('expected the staged table to encode as Arrow IPC');
    }
    expect((decodeStepValue(staged) as Table).toRecords()).toEqual([{ service: 'checkout' }]);
    expect((decodeStepValue(encoded) as Table).toRecords()).toEqual([
      { service: 'checkout', level: 'critical' },
    ]);
  });

  test('exportedRunState merges the staged entries like a state-write checkpoint', () => {
    const encoded = encodeStagedStepValue(
      { 'noemata.alert': { set: { key: 'k' } } },
      encodeStepValue(Table.fromArrays({ n: [1] })),
    );
    const state = exportedRunState(null, [encoded]);
    expect(state).toEqual({
      entries: { 'noemata.alert': { value: { key: 'k' } } },
    });
  });

  test('exportedRunState deletes removed keys and keeps unstaged keys', () => {
    const seed = {
      entries: {
        'noemata.alert': encodeStepValue({ firing: 1 }),
        'noemata.seen': encodeStepValue({ rows: 2 }),
      },
    };
    const encoded = encodeStagedStepValue(
      { 'noemata.alert': { remove: {} }, 'noemata.cursor': { set: 3 } },
      encodeStepValue(null),
    );
    expect(encoded).toEqual({
      entries: { 'noemata.cursor': { value: 3 } },
      removed: ['noemata.alert'],
      value: { value: null },
    });
    expect(exportedRunState(seed, [encoded])).toEqual({
      entries: {
        'noemata.seen': { value: { rows: 2 } },
        'noemata.cursor': { value: 3 },
      },
    });
  });

  test('a later checkpoint sets a key an earlier checkpoint removed', () => {
    const removal = encodeStagedStepValue(
      { 'noemata.alert': { remove: {} } },
      encodeStepValue(null),
    );
    const write = encodeStagedStepValue({ 'noemata.alert': { set: 'new' } }, encodeStepValue(null));
    expect(exportedRunState(null, [removal, write])).toEqual({
      entries: { 'noemata.alert': { value: 'new' } },
    });
    expect(exportedRunState(null, [write, removal])).toBeNull();
  });
});

describe('settledStepValue', () => {
  test('stores a table without its provenance, and never reads the provenance', () => {
    let reads = 0;
    const query = {
      get executed(): string {
        reads++;
        return 'SELECT 1';
      },
    };
    const table = Table.fromArrays({ n: [1] })
      .withColumnMeta({ n: { label: 'Count' } })
      .withSource({ database: { query } });
    const encoded = encodeStepValue(table);
    const settled = settledStepValue(table, encoded) as Table;
    expect({
      decoded: serializeTableValue(decodeStepValue(encoded)),
      settled: { source: settled.source, columnMeta: settled.columnMeta },
      reads,
    }).toEqual({
      decoded: {
        rows: [{ n: 1 }],
        meta: {},
        columnMeta: { n: { label: 'Count' } },
        ipc: tableToIPCBytes(
          Table.fromArrays({ n: [1] }).withColumnMeta({ n: { label: 'Count' } }),
        ),
      },
      settled: { source: undefined, columnMeta: { n: { label: 'Count' } } },
      reads: 0,
    });
  });

  const nullable = (value: InMemoryValueType['value']): InMemoryValueType => ({
    value,
    nullable: true,
  });

  test('hands on an in-memory result as its checkpoint decodes', () => {
    const table = inMemoryResult({
      service: [nullable({ string: {} }), ['checkout', null, 'cart']],
      requests: [nullable({ integer: { bits: 64, signed: false } }), [3n, 0n, null]],
      delta: [nullable({ integer: { bits: 32, signed: true } }), [-1, null, 2]],
      rate: [nullable({ float: { bits: 64 } }), [0.25, Number.NaN, null]],
      firing: [nullable({ boolean: {} }), [true, null, false]],
      at: [nullable({ temporal: { unit: 'millisecond' } }), [1_700_000_000_000, 0, null]],
      values: [nullable({ list: { element: nullable({ float: { bits: 64 } }) } }), [[1], [], null]],
    }).withColumnMeta({ rate: { format: 'percent' } });
    const encoded = encodeStepValue(table);
    expect(serializeTableValue(settledStepValue(table, encoded))).toEqual(
      serializeTableValue(decodeStepValue(encoded)),
    );
  });

  test('hands on the value of a dual checkpoint as it decodes', () => {
    const table = Table.fromArrays({ service: ['checkout'], level: ['critical'] });
    const encoded = encodeStagedStepValue(
      { 'noemata.alert': { set: Table.fromArrays({ service: ['checkout'] }) } },
      encodeStepValue(table),
    );
    expect(serializeTableValue(settledStepValue(table, encoded))).toEqual(
      serializeTableValue(decodeStepValue(encoded)),
    );
  });

  test('hands on a value other than a table in its JSON-safe form', () => {
    const value = { at: new Date(1_700_000_000_000), skipped: undefined, count: 2 };
    expect(settledStepValue(value, encodeStepValue(value))).toEqual({
      at: '2023-11-14T22:13:20.000Z',
      count: 2,
    });
  });
});
