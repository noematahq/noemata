import { describe, expect, it } from 'vitest';
import { batchType, dictionary, int64, timestamp, uint64, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { tableFromIPCBytes, tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import { timeAxisColumnOf } from '../time/time_context.ts';

describe('table IPC round-trip', () => {
  it('preserves column types, table meta, and column meta', () => {
    const table = Table.fromArrays(
      {
        service: ['checkout', 'cart'],
        at: [1_755_600_000_000, 1_755_600_060_000],
        value: [0.12, 0.01],
      },
      { types: { at: timestamp() }, columnMeta: { value: { format: 'percent' } } },
    ).withMeta({ note: 'journal fidelity' });

    const restored = tableFromIPCBytes(tableToIPCBytes(table));

    // Arrow types survive natively — the timestamp column stays a timestamp
    // (the exact loss the JSON row-record encoding had: epoch numbers with
    // their type dropped).
    expect(restored.getChild('at').toArrow().type).toEqual(table.getChild('at').toArrow().type);
    expect(restored.toRecords()).toEqual(table.toRecords());
    expect(restored.meta.note).toBe('journal fidelity');
    expect(restored.columnMeta.value).toEqual({ format: 'percent' });
  });

  it('writes a multi-batch table with its record batches', () => {
    const table = Table.fromArrays(
      { service: ['cart', 'checkout', 'cart'], duration: [1n, 2n, 3n] },
      {
        types: { service: dictionary(utf8()), duration: int64() },
        maxBatchRows: 2,
      },
    ).withMeta({ note: 'batched' });

    const restored = tableFromIPCBytes(tableToIPCBytes(table));

    expect({
      batches: restored.toArrow().children.map((column) => column.data.length),
      records: restored.toRecords(),
      note: restored.meta.note,
    }).toEqual({ batches: [2, 2], records: table.toRecords(), note: 'batched' });
  });

  it('preserves the time context, so a checkpointed result still knows its grid', () => {
    // The context is the only record of the window and the bucket width once a
    // table leaves the process — a workflow checkpoint, a journalled state
    // table — because nothing in the rows encodes them.
    const window = { start: 1_755_600_000_000, end: 1_755_603_600_000 };
    const table = Table.fromArrays(
      { _time_bucket: [window.start], count: [3] },
      { types: { _time_bucket: timestamp() } },
    ).withTimeContext({
      window,
      effective: window,
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: '_time_bucket', interval: { value: 1, unit: 'hours' } },
    });

    const restored = tableFromIPCBytes(tableToIPCBytes(table));

    expect(restored.meta.time).toEqual(table.meta.time);
    expect(timeAxisColumnOf(restored)).toBe('_time_bucket');
  });

  it('prunes a context pointer whose column the round-trip did not carry', () => {
    const window = { start: 0, end: 1_000 };
    const table = Table.fromArrays({ count: [3] }).withTimeContext({
      window,
      effective: window,
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: '_time_bucket', interval: { value: 1, unit: 'hours' } },
    });

    expect(tableFromIPCBytes(tableToIPCBytes(table)).meta.time?.buckets).toBeUndefined();
  });

  it('preserves 64-bit integers as bigint on the way back in', () => {
    // A 64-bit integer larger than `Number.MAX_SAFE_INTEGER` cannot round-trip
    // through JS `number`. The ClickHouse client reads Arrow IPC with
    // `useBigInt: true` (`ARROW_READ_OPTIONS`); the workflow journal must do
    // the same, otherwise a `count()` / `max(_ts)` state cell that comes back
    // from disk silently loses precision. The in-memory planner also treats a
    // 64-bit integer column as scalar only when every batch was built with
    // `useBigInt`, so a state table without that flag reads as opaque and any
    // scalar over it refuses.
    const wide = 9_007_199_254_740_993n;
    const table = Table.fromArrays(
      { cnt: [wide, 1n], cursor: [wide + 1n, 2n] },
      { types: { cnt: uint64(), cursor: int64() } },
    );
    const restored = tableFromIPCBytes(tableToIPCBytes(table));
    expect(restored.toRecords()).toEqual([
      { cnt: wide, cursor: wide + 1n },
      { cnt: 1n, cursor: 2n },
    ]);
    for (const name of ['cnt', 'cursor'] as const) {
      const column = restored.getChild(name).toArrow();
      for (const batch of column.data) {
        expect(batch.constructor).toBe(batchType(column.type, { useBigInt: true }));
      }
    }
  });

  it('leaves the source table unchanged', () => {
    const table = Table.fromArrays({ a: [1, 2] });
    const before = table.toArrow().schema.metadata;
    tableToIPCBytes(table);
    expect(table.toArrow().schema.metadata).toBe(before);
  });
});
