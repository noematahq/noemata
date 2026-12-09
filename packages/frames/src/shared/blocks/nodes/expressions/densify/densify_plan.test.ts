import { describe, expect, test, vi } from 'vitest';
import { int32, int64, tableFromArrays, timestamp, TimeUnit } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { DeferredArrow } from '@noemata/table/deferred_arrow.ts';
import { arrowTablePacket } from '@noemata/table/arrow_transport.ts';
import type { TimeContext } from '@noemata/table/time_context.ts';
import type { DensifyFillValue } from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import { runBoundInMemoryPlan } from '../../../../db/in_memory_executor.ts';
import { executeSQLWorker } from '../../../../db/execute_sql_worker.ts';
import { SQLWorkerPrograms } from '../../../../db/sql_worker_programs.ts';
import {
  appendSQLInput,
  appendSQLResultBlock,
  decodeSQLTable,
  encodeSQLBoundTask,
  encodeSQLTable,
  SQLWireReader,
} from '../../../../db/sql_worker_codec.ts';
import { densify } from './densify.ts';
import { DensifyPlan } from './densify_plan.ts';

const time: TimeContext = {
  window: { start: 0, end: 180_000 },
  effective: { start: 0, end: 180_000 },
  shiftMs: 0,
  timezone: 'UTC',
  buckets: { column: 't', interval: { value: 1, unit: 'minutes' } },
};

function run(query: DensifyPlan, table: Table): Table {
  const planned = query.plan(table);
  return planned.finish(runBoundInMemoryPlan(planned.plan, planned.tables, []));
}

describe('in-memory densification', () => {
  test('keeps provenance on the caller and only preserves ordering when rows remain unchanged', () => {
    const source = Table.fromArrays({ t: [2, 0], value: [7, 8] })
      .withSource({
        database: { query: { executed: 'SELECT t, value FROM metrics ORDER BY t DESC' } },
      })
      .withMeta({ label: 'Measurements' })
      .withOrdering([{ column: 't', direction: 'desc' }]);
    for (const by of [[], ['value']]) {
      const plans = new DensifyPlan('t', by, 0);
      const expected = densify(source, { along: 't', by, fill: 0 });
      const result = run(plans, source);
      expect({ rows: result.toRecords(), meta: result.meta }).toEqual({
        rows: expected.toRecords(),
        meta: expected.meta,
      });
      expect(plans.plan(source).tables.get('series')!.meta).toEqual({
        time: undefined,
        ordering: source.ordering,
      });
    }
  });

  test('plans a received table without readers and executes the shared instruction with runtime metadata', () => {
    const source = Table.fromArrays(
      { t: [0], g: ['a'], value: [7] },
      { types: { t: timestamp(TimeUnit.MILLISECOND), value: int32() } },
    ).withTimeContext(time);
    const received = decodeSQLTable(structuredClone(encodeSQLTable(source)));
    const read = vi.spyOn(DeferredArrow.prototype, 'arrow', 'get');
    let planned: ReturnType<DensifyPlan['plan']>;
    try {
      planned = new DensifyPlan('t', ['g'], 0).plan(received);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
    const message = encodeSQLBoundTask(planned.plan.handle, []);
    appendSQLResultBlock(message, null);
    for (const [name, table] of planned.tables) {
      message.push(name);
      appendSQLInput(message, table);
    }
    const result = executeSQLWorker(structuredClone(message), new SQLWorkerPrograms(), null);
    const sent = structuredClone(result.value, { transfer: result.transferList });
    const inputs = [...planned.tables.values()];
    const reader = new SQLWireReader(sent);
    expect(reader.refusal()).toBeNull();
    reader.arenaPacket();
    const output = planned.finish(reader.resultPacketTable((index) => inputs[index]!));
    expect({ rows: output.toRecords(), meta: output.meta, input: source.toRecords() }).toEqual({
      rows: [
        { t: 0, g: 'a', value: 7 },
        { t: 60_000, g: 'a', value: 0 },
        { t: 120_000, g: 'a', value: 0 },
      ],
      meta: source.meta,
      input: [{ t: 0, g: 'a', value: 7 }],
    });
  });

  test.each<DensifyFillValue>([0, null])(
    'preserves source values, duplicates, null keys and row order with fill %s',
    (fill) => {
      const source = Table.fromArrays(
        {
          t: [60_000, 0, 60_000, null, 0, 240_000],
          g: ['b', 'a', 'b', 'b', null, 'a'],
          value: [1n, null, 3n, 4n, 5n, 9007199254740993n],
          note: ['one', 'two', 'three', 'four', 'five', 'six'],
        },
        { types: { t: timestamp(TimeUnit.MILLISECOND), value: int64() } },
      ).withTimeContext(time);
      const actual = run(new DensifyPlan('t', ['g'], fill), source);
      expect({
        rows: actual.toRecords(),
        meta: actual.meta,
        columnMeta: actual.columnMeta,
      }).toEqual({
        rows: densify(source, { along: 't', by: ['g'], fill }).toRecords(),
        meta: source.meta,
        columnMeta: source.columnMeta,
      });
      expect(actual.getChild('value').type).toEqual(int64());
    },
  );

  test('fills an ungrouped bucket grid and leaves complete ungrouped sources untouched', () => {
    const query = new DensifyPlan('t', [], 0);
    const source = Table.fromArrays(
      { t: [120_000, 0], value: [3, 1] },
      {
        types: { t: timestamp(TimeUnit.MILLISECOND), value: int32() },
      },
    ).withTimeContext(time);
    expect(run(query, source).toRecords()).toEqual(
      densify(source, { along: 't', by: [], fill: 0 }).toRecords(),
    );
    const complete = Table.fromArrays(
      { t: [120_000, 0, 60_000], value: [3, 1, 2] },
      {
        types: { t: timestamp(TimeUnit.MILLISECOND) },
      },
    ).withTimeContext(time);
    expect(run(query, complete).toRecords()).toEqual(complete.toRecords());
  });

  test('shares plan storage across changing source values and window bounds', () => {
    const query = new DensifyPlan('t', ['g'], 0);
    const input = (offset: number) =>
      Table.fromArrays(
        { t: [offset], g: ['a'], value: [1] },
        {
          types: { t: timestamp(TimeUnit.MILLISECOND), value: int32() },
        },
      ).withTimeContext({
        ...time,
        window: { start: offset, end: offset + 180_000 },
        effective: { start: offset, end: offset + 180_000 },
      });
    const first = query.plan(input(0));
    const next = query.plan(input(180_000));
    expect(next.plan).toBe(first.plan);
    expect(run(query, input(180_000)).toRecords()).toEqual([
      { t: 180_000, g: 'a', value: 1 },
      { t: 240_000, g: 'a', value: 0 },
      { t: 300_000, g: 'a', value: 0 },
    ]);
  });

  test('runs float and Unicode axes, empty inputs and high-precision Arrow inputs', () => {
    const microseconds = tableFromArrays(
      { t: [0, 1], g: ['a', 'b'], value: [1, 2] },
      {
        types: { t: timestamp(TimeUnit.MICROSECOND) },
      },
    );
    for (const source of [
      Table.fromArrays({ t: [1.5, 2.5], g: ['a', 'b'], value: [1, 2] }),
      Table.fromArrays({ t: [], g: [], value: [] }),
      Table.fromArrays({ t: ['\u{10000}', '\uE000'], g: ['a', 'b'], value: [1, 2] }),
      Table.fromArrowPacket(arrowTablePacket(microseconds, true), {}, {}),
    ]) {
      expect(run(new DensifyPlan('t', ['g'], 0), source).toRecords()).toEqual(
        densify(source, { along: 't', by: ['g'], fill: 0 }).toRecords(),
      );
    }
  });

  test('carries JSON codec bytes without decoding malformed input', () => {
    const source = Table.fromArrays(
      { t: [0, 1], g: ['a', 'b'], payload: ['{"x":1}', 'NOT JSON'] },
      { types: { t: int32() } },
    ).withColumnMeta({ payload: { codec: 'json' } });
    const result = run(new DensifyPlan('t', ['g'], null), source);
    expect({
      values: Array.from(result.getChild('payload').toArrow().toArray()),
      meta: result.columnMeta,
    }).toEqual({
      values: ['{"x":1}', null, null, 'NOT JSON'],
      meta: source.columnMeta,
    });
  });

  test('updates scaffold fill when time pointers change without changing the schema', () => {
    const query = new DensifyPlan('t', ['g'], 0);
    const source = Table.fromArrays(
      { t: [0], g: ['a'], value: [1] },
      { types: { t: timestamp(TimeUnit.MILLISECOND), value: int32() } },
    ).withTimeContext(time);
    expect(Array.from(run(query, source).getChild('value').toArray())).toEqual([1, 0, 0]);
    const scaffold = source.withTimeContext({ ...time, timestampColumn: 'value' });
    expect(run(query, scaffold).toRecords()).toEqual(
      densify(scaffold, { along: 't', by: ['g'], fill: 0 }).toRecords(),
    );
  });

  test('preserves null-axis rows and source columns without any metrics', () => {
    const source = Table.fromArrays(
      { t: [null, null], g: ['b', 'a'] },
      { types: { t: timestamp(TimeUnit.MILLISECOND) } },
    ).withTimeContext(time);
    expect(run(new DensifyPlan('t', ['g', 'g'], null), source).toRecords()).toEqual(
      densify(source, { along: 't', by: ['g'], fill: null }).toRecords(),
    );
  });
});
