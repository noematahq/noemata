import { afterEach, describe, expect, it } from 'vitest';
import { dictionary, int64, timestamp, uint64, utf8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemoryQueryPlan } from '@noemata/sql/plan/query_plan.ts';
import { publishBoundInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { Table } from '@noemata/table/table.ts';
import { grainColumn, pairColumn, unpackGrain, unpackPair } from '@noemata/table/pair.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { inMemorySchemas } from '../../shared/db/in_memory_schema.ts';
import { executeInMemoryPlan } from '../../shared/db/execute_in_memory_plan.ts';
import { createSQLWorker } from '../../shared/db/create_sql_worker.ts';
import { registerStatementTasks } from '../../shared/db/register_statement_tasks.ts';
import { executeEngineStatement } from '../../shared/db/testing/execute_engine_statement.ts';
import { resultTable } from '../../shared/db/testing/result_table.ts';
import { decodeSQLTable, encodeSQLTable } from '../../shared/db/sql_worker_codec.ts';
import { SQLWorkerArena } from '../../shared/db/sql_worker_arena.ts';

const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);
const filename = new URL('./sql_worker.ts', import.meta.url);
const lifetimes: AbortController[] = [];
const pools: WorkerPoolManager[] = [];
const arenas: SQLWorkerArena[] = [];

afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) {
    lifetime.abort();
  }
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
  for (const arena of arenas.splice(0)) {
    arena.dispose();
    // Every task released its inputs and its result block.
    expect(arena.arena.stats()).toMatchObject({ liveBlocks: 0, allocatedBytes: 0 });
  }
});

/** A small arena that each test executor creates when it runs with one. */
function testArena(): SQLWorkerArena {
  const arena = new SQLWorkerArena(
    new SharedArena({
      budgetBytes: 4 << 20,
      segmentBytes: 4 << 20,
      minBlockBytes: 1024,
      outsideBytes: () => 0,
    }),
  );
  arenas.push(arena);
  return arena;
}

/**
 * The executor of bound plans and the in-memory engine of statements over
 * one pool, with workers disabled, enabled, or enabled with an arena.
 */
function executor(mode: boolean | 'arena') {
  const lifetime = new AbortController();
  const arena = mode === 'arena' ? testArena() : null;
  const pool = new WorkerPoolManager(
    { enabled: mode !== false, kinds: {} },
    {
      backend: nativeWorkerBackend,
      signal: lifetime.signal,
      resources: (kind) => (kind === 'sql' ? (arena?.resources ?? null) : null),
    },
  );
  lifetimes.push(lifetime);
  pools.push(pool);
  // An enabled pool runs every statement on a thread, and every bound plan
  // that works on a cell; a bound plan that only selects columns runs inline.
  return {
    execute: createSQLWorker(pool, { filename, inlineBelowCells: 0, arena }),
    engine: registerStatementTasks(pool, {
      filename,
      dialects: { clickhouse: CLICKHOUSE_STATEMENT_AST },
      arena,
      rules: { clickhouse: CLICKHOUSE_IN_MEMORY_RULES },
      signal: lifetime.signal,
    }).engine({ name: 'clickhouse', dialect: CLICKHOUSE_STATEMENT_AST, inlineBelowCells: 0 }),
    signal: lifetime.signal,
    arena,
  };
}

/** Every row and column of `ext`, through an operation on its rows. */
const EVERY_ROW = 'SELECT * FROM ext LIMIT 1000';

/**
 * The plan of `sql` bound to `tables`, which `executeInMemoryPlan` runs
 * directly, and its execution parameters.
 */
function plan(
  sql: string,
  tables: ReadonlyMap<string, Table>,
  values: Record<string, unknown> = {},
) {
  const bound = planInMemoryQuery(
    dialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    values,
    dialect,
  );
  if ('remote' in bound.plan) {
    throw new Error(bound.plan.remote.reason);
  }
  return { bound: bound.plan.in_memory, parameters: bound.parameters };
}

/** Runs the statement `sql` over `tables` through the engine of `worker`. */
async function run(
  worker: ReturnType<typeof executor>,
  sql: string,
  tables: ReadonlyMap<string, Table>,
  options: { values?: Record<string, unknown>; signal?: AbortSignal } = {},
): Promise<Table> {
  const execution = executeEngineStatement(
    worker.engine,
    dialect,
    dialect.parseOrThrow(q.uncached, sql),
    tables,
    {
      parameters: options.values ?? {},
      signal: options.signal ?? worker.signal,
      lifetime: null,
      resultSize: null,
    },
  );
  return resultTable(await execution.result);
}

/** A bound plan that adds its first parameter to the first column of `ext`, as the column `next`. */
const NEXT: InMemoryQueryPlan<number> = {
  source: { external_table: { name: 'ext', alias: null } },
  operations: [
    {
      compute: {
        columns: [
          {
            output: 'next',
            type: scalarValueType('number'),
            expression: {
              add: {
                left: { column: { ref: 0 } },
                right: { parameter: { index: 0 } },
                type: scalarValueType('number'),
              },
            },
          },
        ],
      },
    },
  ],
};

/** Runs {@link NEXT} over `tables` through the executor of `worker`. */
async function runNext(
  worker: ReturnType<typeof executor>,
  tables: ReadonlyMap<string, Table>,
  parameters: number[],
): Promise<Record<string, unknown>[]> {
  const result = await worker
    .execute(publishBoundInMemoryPlan(NEXT), tables, {
      signal: worker.signal,
      lifetime: null,
      parameters,
    })
    .run();
  return resultTable(result).toRecords();
}

describe.each([false, true, 'arena'] as const)('SQL workers enabled: %s', (enabled) => {
  it.each([
    'SELECT * FROM ext',
    'SELECT name FROM ext WHERE id > 1 ORDER BY id DESC LIMIT 1',
    'SELECT id + 1 AS next FROM ext ORDER BY id',
    'SELECT name, count() AS n, max(id) AS largest FROM ext GROUP BY name ORDER BY name',
    'SELECT id, row_number() OVER (ORDER BY id) AS rank FROM ext',
    'SELECT name FROM (SELECT name, id FROM ext WHERE id > 1) ORDER BY id',
    'SELECT l.id AS left_id, r.name AS right_name FROM ext AS l LEFT JOIN ext AS r ON l.id = r.id ORDER BY l.id',
    'SELECT * FROM ext WHERE id < 0',
  ])('matches direct execution: %s', async (sql) => {
    const input = Table.fromArrays({ id: [1, 2, 3], name: ['a', 'b', 'b'] });
    const tables = new Map([['ext', input]]);
    const { bound, parameters } = plan(sql, tables);
    const expected = executeInMemoryPlan(bound, tables, { parameters, program: null });
    const worker = executor(enabled);
    const { arena } = worker;
    const result = await run(worker, sql, tables);
    if (arena !== null) {
      // The input and the result both crossed through the arena; an empty result has no bytes.
      expect({
        published: arena.publications.stats().publications,
        copied: arena.stats().copiedBytes > 0 || result.numRows === 0,
        spilled: arena.stats().spilledBytes,
      }).toEqual({
        published: 1,
        copied: true,
        spilled: {
          input: { oversized: 0, exhausted: 0, fragmented: 0, unaligned: 0 },
          result: { oversized: 0, exhausted: 0, fragmented: 0, overflow: 0, unaligned: 0 },
        },
      });
    }
    expect({
      rows: result.toRecords(),
      fields: result.fields(),
      meta: result.meta,
      columns: result.columnMeta,
    }).toEqual({
      rows: expected.toRecords(),
      fields: expected.fields(),
      meta: expected.meta,
      columns: expected.columnMeta,
    });
    expect(input.toRecords()).toEqual([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' },
      { id: 3, name: 'b' },
    ]);
  });

  it('plans against selected columns before transferring them', async () => {
    const original = Table.fromArrays({ omitted: ['large payload'], id: [7], name: ['chosen'] });
    const selected = original.select(['name', 'id']);
    const tables = new Map([['ext', selected]]);
    const result = await run(executor(enabled), 'SELECT name FROM ext WHERE id = 7', tables);
    expect(decodeSQLTable(encodeSQLTable(selected)).names).toEqual(['name', 'id']);
    expect(result.toRecords()).toEqual([{ name: 'chosen' }]);
    expect(original.names).toEqual(['omitted', 'id', 'name']);
    expect(original.toRecords()).toEqual([{ omitted: 'large payload', id: 7, name: 'chosen' }]);
  });

  it('preserves metadata, nulls, batches, bigint and timestamps', async () => {
    const input = Table.fromArrays(
      { id: [9007199254740993n, null], at: [1755600000000, 1755600060000], label: ['first', null] },
      {
        types: { id: int64(), at: timestamp(), label: utf8() },
        maxBatchRows: 1,
        columnMeta: { label: { label: 'Name' } },
      },
    ).withMeta({ note: 42n, lookup: new Map([['a', 'b']]) });
    const tables = new Map([['ext', input]]);
    const result = await run(executor(enabled), EVERY_ROW, tables);
    expect({ rows: result.toRecords(), meta: result.meta, columns: result.columnMeta }).toEqual({
      rows: input.toRecords(),
      meta: input.meta,
      columns: input.columnMeta,
    });
  });

  it('supports structured-cloned bigint plan literals', async () => {
    const input = Table.fromArrays({ id: [9007199254740993n, 1n] }, { types: { id: int64() } });
    const tables = new Map([['ext', input]]);
    const result = await run(
      executor(enabled),
      'SELECT id FROM ext WHERE id = {id:Int64}',
      tables,
      {
        values: { id: 9007199254740993n },
      },
    );
    expect(result.toRecords()).toEqual([{ id: 9007199254740993n }]);
  });

  it('round-trips sliced dictionary columns without including omitted rows', async () => {
    const input = Table.fromArrays(
      { label: ['a', 'b', 'c'] },
      { types: { label: dictionary(utf8()) } },
    ).slice(1, 2);
    const tables = new Map([['ext', input]]);
    expect((await run(executor(enabled), EVERY_ROW, tables)).toRecords()).toEqual([{ label: 'b' }]);
  });
});

it('skips IPC and preserves wrapper identity in disabled mode', async () => {
  const input = Table.fromArrays({ id: [1] }).withMeta({ callback: () => 1 });
  const tables = new Map([['ext', input]]);
  expect(await run(executor(false), 'SELECT * FROM ext', tables)).toBe(input);
});

it('rejects cancellation before serializing an input', async () => {
  const input = Table.fromArrays({ id: [1] }).withMeta({ callback: () => 1 });
  const tables = new Map([['ext', input]]);
  await expect(
    run(executor(true), EVERY_ROW, tables, { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('does not serialize an input table that a bound plan does not read', async () => {
  const input = Table.fromArrays({ id: [1] });
  const unrelated = input.withMeta({ callback: () => 1 });
  const tables = new Map([
    ['ext', input],
    ['unused', unrelated],
  ]);
  expect(await runNext(executor(true), tables, [10])).toEqual([{ id: 1, next: 11 }]);
});

it('reuses one shared plan across changed inputs, failures and a replacement pool', async () => {
  const first = executor(true);
  const runShared = (worker: ReturnType<typeof executor>, id: number, parameters: number[]) =>
    runNext(worker, new Map([['ext', Table.fromArrays({ id: [id] })]]), parameters);
  const initial = await runShared(first, 1, [10]);
  await expect(runShared(first, 7, [])).rejects.toThrow('parameter');
  const later = await runShared(first, 7, [20]);
  const replacement = executor(true);
  expect({ initial, later, replaced: await runShared(replacement, 9, [30]) }).toEqual({
    initial: [{ id: 1, next: 11 }],
    later: [{ id: 7, next: 27 }],
    replaced: [{ id: 9, next: 39 }],
  });
});

it('transfers nested paired UInt64 values without changing their extraction', async () => {
  const current = Table.fromArrays(
    { memory: [9007199254740993n] },
    { types: { memory: uint64() } },
  );
  const previous = Table.fromArrays(
    { memory: [9007199254740991n] },
    { types: { memory: uint64() } },
  );
  const window = pairColumn(current.getChild('memory'), previous.getChild('memory'));
  const series = pairColumn(current.getChild('memory'), previous.getChild('memory'));
  const tables = new Map([['ext', Table.fromColumns([['memory', grainColumn(window, series)]])]]);
  const result = await run(executor('arena'), EVERY_ROW, tables);
  const unpacked = unpackGrain(result.getChild('memory'))!;
  expect({
    window: unpackPair(unpacked.window)!.foreground.raw(0),
    series: unpackPair(unpacked.series)!.background.raw(0),
  }).toEqual({
    window: 9007199254740993n,
    series: 9007199254740991n,
  });
});

it('overflows the block of a bound plan whose result outgrows its inputs once, and fits the next', async () => {
  const worker = executor('arena');
  const arena = worker.arena!;
  // About 15 KiB of input in a 16 KiB block; the result adds a column of the same size.
  const ids = Array.from({ length: 1_900 }, (_, index) => index);
  const tables = new Map([['ext', Table.fromArrays({ id: ids })]]);
  // No object owns a bound plan across runs, so both tasks use the size that the arena keeps.
  const runNextAgain = async () =>
    resultTable(
      await worker
        .execute(publishBoundInMemoryPlan(NEXT), tables, {
          signal: worker.signal,
          lifetime: null,
          parameters: [10],
        })
        .run(),
    );
  const first = await runNextAgain();
  const afterFirst = arena.stats();
  const second = await runNextAgain();
  const afterSecond = arena.stats();
  const expected = ids.map((id) => ({ id, next: id + 10 }));
  expect({
    rows: [first.toRecords(), second.toRecords()],
    overflow: [afterFirst.spilledBytes.result.overflow, afterSecond.spilledBytes.result.overflow],
    copied: [afterFirst.copiedBytes, afterSecond.copiedBytes > 0],
  }).toEqual({
    rows: [expected, expected],
    overflow: [first.bufferByteLength(), first.bufferByteLength()],
    copied: [0, true],
  });
});
