import { afterEach, describe, expect, it } from 'vitest';
import { float64 } from '@uwdata/flechette';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { pairColumn } from '@noemata/table/pair.ts';
import { TIME_BUCKET } from '../../shared/db/frame_runtime.ts';
import { createSQLWorker } from '../../shared/db/create_sql_worker.ts';
import { runBoundInMemoryPlan } from '../../shared/db/in_memory_executor.ts';
import { resultTable } from '../../shared/db/testing/result_table.ts';
import {
  ChangesPlan,
  type ChangesOptions,
} from '../../shared/blocks/nodes/expressions/changes/changes.ts';

/** Plans and runs change detection on this thread. */
function changes(from: Table, options: ChangesOptions): Table {
  const { plan, tables, parameters, annotate } = new ChangesPlan().plan(from, options);
  return annotate(runBoundInMemoryPlan(plan, tables, parameters));
}

const filename = new URL('./sql_worker.ts', import.meta.url);
const lifetimes: AbortController[] = [];
const pools: WorkerPoolManager[] = [];

afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) {
    lifetime.abort();
  }
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
});

const INTERVAL_MS = 300_000;
const START_MS = Date.UTC(2026, 0, 1);

/** A deterministic pseudo-random sequence in [-0.5, 0.5). */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648 - 0.5;
  };
}

/** 288 five-minute buckets per service, shaped like a detection's bucket series. */
function detectionSeries(): Table {
  const shapes: Record<string, (i: number, r: number) => number | null> = {
    step: (i, r) => (i < 200 ? 10 : 18) + r,
    spike: (i, r) => (i === 150 ? 60 : 10) + r,
    trend: (i, r) => (i < 120 ? 5 : 5 + (i - 120) * 0.2) + r,
    seasonal: (i, r) => 10 + 4 * Math.sin((2 * Math.PI * i) / 24) + r * 0.5,
    gaps: (i, r) => (i % 17 === 0 ? null : (i < 100 ? 3 : 1) + r),
    flat: () => 4,
    late_step: (i, r) => (i < 282 ? 2 : 9) + r * 0.2,
  };
  const rows: Record<string, unknown>[] = [];
  for (const [index, [service, shape]] of Object.entries(shapes).entries()) {
    const random = noise(index + 1);
    for (let i = 0; i < 288; i += 1) {
      rows.push({
        [TIME_BUCKET]: START_MS + i * INTERVAL_MS,
        service,
        changes_value: shape(i, random()),
      });
    }
  }
  const window = { start: START_MS, end: START_MS + 288 * INTERVAL_MS };
  return Table.fromDocuments(rows).withTimeContext({
    window,
    effective: window,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: TIME_BUCKET, interval: { value: 5, unit: 'minutes' } },
  });
}

/** A pair-valued series: detection reads the foreground. */
function pairSeries(): Table {
  const random = noise(42);
  const foreground: number[] = [];
  const background: number[] = [];
  for (let i = 0; i < 120; i += 1) {
    foreground.push((i < 60 ? 1 : 6) + random());
    background.push(1 + random());
  }
  return Table.fromColumns([
    [
      TIME_BUCKET,
      Column.fromArray(
        foreground.map((_, i) => START_MS + i * INTERVAL_MS),
        float64(),
      ),
    ],
    [
      'value',
      pairColumn(Column.fromArray(foreground, float64()), Column.fromArray(background, float64())),
    ],
  ]);
}

const CASES: readonly [name: string, table: () => Table, options: ChangesOptions][] = [
  [
    'detection series per service',
    detectionSeries,
    { value: 'changes_value', by: ['service'], now: START_MS + 288 * INTERVAL_MS },
  ],
  [
    'detection series with knobs',
    detectionSeries,
    {
      value: 'changes_value',
      by: ['service'],
      kinds: ['step', 'spike'],
      minMagnitude: 1,
      minSegmentSize: 5,
      seasonality: 'none',
      as: { kind: 'change_type', provisional: 'internal_provisional' },
      now: START_MS + 288 * INTERVAL_MS,
    },
  ],
  ['pair value', pairSeries, { value: 'value', now: START_MS + 120 * INTERVAL_MS }],
];

function executor(enabled: boolean) {
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    { enabled, kinds: {} },
    { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
  );
  lifetimes.push(lifetime);
  pools.push(pool);
  return {
    execute: createSQLWorker(pool, { filename, inlineBelowCells: 0, arena: null }),
    signal: lifetime.signal,
  };
}

/** The columns, column meta and annotated rows of a `changes` result. */
function serialize(table: Table, options: ChangesOptions) {
  const kind = options.as?.kind ?? 'kind';
  return {
    names: table.names,
    rows: table.numRows,
    column_meta: table.columnMeta,
    annotated: table.toRecords().filter((row) => row[kind] !== null),
  };
}

describe('changes detection as an in-memory plan', () => {
  it.each(CASES)('matches the expression implementation: %s', (_name, table, options) => {
    expect(serialize(changes(table(), options), options)).toMatchSnapshot();
  });

  describe.each([false, true])('SQL workers enabled: %s', (enabled) => {
    it.each(CASES)('matches inline execution: %s', async (_name, table, options) => {
      const source = table();
      const expected = changes(source, options);
      const { plan, tables, parameters, annotate } = new ChangesPlan().plan(source, options);
      const { execute, signal } = executor(enabled);
      const execution = execute(plan, tables, {
        signal,
        lifetime: null,
        parameters,
      });
      expect(execution.mode).toBe(enabled ? 'worker' : 'inline');
      expect(serialize(annotate(resultTable(await execution.run())), options)).toEqual(
        serialize(expected, options),
      );
    });
  });

  it('reuses instructions with fresh settling instants through a worker, including failure recovery', async () => {
    const source = detectionSeries();
    const now = START_MS + 287 * INTERVAL_MS;
    const options = { value: 'changes_value', by: ['service'], minSegmentSize: 6 };
    const plans = new ChangesPlan();
    const first = plans.plan(source, { ...options, now });
    const later = plans.plan(source, { ...options, now: now + 86_400_000 });
    expect(later.plan).toBe(first.plan);
    const { execute, signal } = executor(true);
    const run = async (parameters: readonly number[]) => {
      const result = execute(first.plan, first.tables, {
        lifetime: null,
        signal,
        parameters,
      });
      expect(result.mode).toBe('worker');
      return first
        .annotate(resultTable(await result.run()))
        .toRecords()
        .filter((row) => row.service === 'late_step' && row.kind !== null)
        .map((row) => row.provisional);
    };
    await expect(run([])).rejects.toThrow('parameter 0');
    expect(await run(first.parameters)).toEqual([true]);
    expect(await run(later.parameters)).toEqual([false]);
    await expect(run([])).rejects.toThrow('parameter 0');
    expect(await run(first.parameters)).toEqual([true]);
  });
});
