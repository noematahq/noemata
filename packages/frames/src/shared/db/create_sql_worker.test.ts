import { float32, int64, int8, timestamp, TimeUnit, uint64 } from '@uwdata/flechette';
import { expect, it, vi } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import {
  isInMemoryPlan,
  type InMemoryExpression,
  type InMemoryQueryPlan,
} from '@noemata/sql/plan/query_plan.ts';
import { publishBoundInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type {
  WorkerTaskDefinition,
  WorkerTaskRegistry,
} from '@noemata/workers/worker_pool_types.ts';
import type { WorkerResult } from '@noemata/workers/worker_result.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';
import { visitArrowColumnViews } from '@noemata/table/arrow_transport_storage.ts';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { bindMockStatement } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { preparedStatementOf } from './testing/prepared_statement.ts';
import { createSQLWorker } from './create_sql_worker.ts';
import { ExecutionRegions } from './execution_regions.ts';
import { compiledStatementOf } from './testing/compiled_statement.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { registerStatementTasks } from './register_statement_tasks.ts';
import { executeEngineStatement } from './testing/execute_engine_statement.ts';
import { inProcessSQLWorkers } from './testing/in_process_sql_workers.ts';
import { resultTable } from './testing/result_table.ts';
import type { SQLWorkerInput, SQLWorkerMessage, SQLWorkerOutput } from './sql_worker_types.ts';
import { encodeSQLResult, sqlResultBlock, sqlTablePacket } from './sql_worker_codec.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { SQLWorkerArena } from './sql_worker_arena.ts';
import { openSQLWorkerArena, type SQLWorkerArenaAccess } from './sql_worker_arena_resources.ts';

const DIALECTS = { [testDialect.name]: testDialect.inMemoryStatements.dialect };
const RULES = { [testDialect.name]: testDialect.inMemoryTypeRules };
const filename = new URL('file:///sql_worker.ts');

/** A registry whose task records that it ran and answers with an empty table. */
function recordingRegistry(
  task: { mode: 'inline' | 'worker'; full: boolean } = { mode: 'worker', full: false },
) {
  const run = vi.fn(async () => Table.fromArrays({}));
  const definitions: WorkerTaskDefinition<SQLWorkerInput, Table, unknown, unknown>[] = [];
  const registry: WorkerTaskRegistry = {
    register: (_kind, definition) => {
      definitions.push(definition as never);
      return { ...task, run } as never;
    },
  };
  return { registry, run, definitions };
}

/** The executor of bound plans over `registry`. */
function sqlWorker(
  registry: WorkerTaskRegistry,
  options: { inlineBelowCells?: number; arena?: SQLWorkerArena | null } = {},
) {
  return createSQLWorker(registry, {
    filename,
    inlineBelowCells: options.inlineBelowCells ?? 0,
    arena: options.arena ?? null,
  });
}

const T = { external_table: { name: 't', alias: null } } as const;
/** The first column of the input. */
const FIRST: InMemoryExpression<number> = { column: { ref: 0 } };
/** Whether the first column is greater than zero. */
const POSITIVE: InMemoryExpression<number> = {
  compare: {
    operator: 'greater_than',
    left: FIRST,
    right: { literal: { value: 0, id: null } },
    strings: 'utf8',
  },
};

/**
 * Plans bound to the first column of the input `t`, by what each does. The
 * statement planner produces no bound plan, so the tests of the executor
 * write theirs.
 */
const BOUND = {
  /** `SELECT * FROM t LIMIT 5`. A slice copies the rows it keeps, so it works on each row. */
  slice: { source: T, operations: [{ slice: { offset: 0, limit: 5 } }] },
  /** `SELECT * FROM t LIMIT 0`. */
  empty_slice: { source: T, operations: [{ slice: { offset: 0, limit: 0 } }] },
  /** `SELECT * FROM t WHERE value > 0`. */
  filter: { source: T, operations: [{ filter: { predicate: POSITIVE } }] },
  /** `SELECT *, value + 1 AS next FROM t`. */
  compute: {
    source: T,
    operations: [
      {
        compute: {
          columns: [
            {
              output: 'next',
              type: scalarValueType('number'),
              expression: {
                add: {
                  left: FIRST,
                  right: { literal: { value: 1, id: null } },
                  type: scalarValueType('number'),
                },
              },
            },
          ],
        },
      },
    ],
  },
  /** `SELECT * FROM t ORDER BY value`. */
  sort: {
    source: T,
    operations: [{ sort: { items: [{ column: 0, desc: false }], strings: 'utf8' } }],
  },
  /** `SELECT count() AS n FROM t`. */
  aggregate: {
    source: T,
    operations: [
      {
        aggregate: {
          argument_evaluation: 'before_filter',
          signed_zeros: 'equal',
          keys: [],
          aggregates: [
            { output: 'n', count: { expression: null }, type: scalarValueType('bigint') },
          ],
        },
      },
    ],
  },
  /** `SELECT * FROM (SELECT * FROM t WHERE value > 0)`. */
  subquery: {
    source: {
      subquery: {
        plan: { source: T, operations: [{ filter: { predicate: POSITIVE } }] },
        alias: null,
      },
    },
    operations: [],
  },
  /** `SELECT value FROM t`, which only selects a column. */
  project: { source: T, operations: [{ project: { columns: [{ source: 0, output: 'value' }] } }] },
} satisfies Record<string, InMemoryQueryPlan<number>>;

const signal = new AbortController().signal;

/**
 * The in-memory engine of the test dialect over one in-process SQL worker,
 * which plans and runs every statement, and the tasks that crossed to it.
 */
function statementWorker(
  options: {
    arena?: SQLWorkerArena | null;
    access?: SQLWorkerArenaAccess | null;
    served?: (task: string, output: WorkerResult<readonly unknown[]>) => void;
  } = {},
) {
  const arena = options.arena ?? null;
  const { registry, sends } = inProcessSQLWorkers({
    workers: 1,
    dialects: DIALECTS,
    rules: RULES,
    arena: options.access ?? null,
    served: options.served ?? null,
    signal,
  });
  const dialect = testDialect.inMemoryStatements.dialect;
  const engine = registerStatementTasks(registry, {
    filename,
    dialects: DIALECTS,
    arena,
    rules: RULES,
    signal,
  }).engine({ name: testDialect.name, dialect, inlineBelowCells: 0 });
  return { engine, sends };
}

/**
 * Runs the statement `sql` over `source` as `t` in a worker, through the
 * encoding of the statement task and the decoding of its result. `inline` is
 * the result of the plan bound to `source`, which `executeInMemoryPlan` runs
 * on the calling thread without the projection shortcut. `sent` holds the
 * slots of the task message.
 */
async function viaWorker(
  source: Table,
  sql: string,
): Promise<{ received: Table; inline: Table; sent: unknown[] }> {
  const { engine, sends } = statementWorker();
  const tables = new Map([['t', source]]);
  const node = testDialect.parseOrThrow(q.uncached, sql);
  const { plan: bound, parameters } = planInMemoryQuery(
    node,
    inMemorySchemas(tables),
    {},
    testDialect,
  );
  if (!isInMemoryPlan(bound)) {
    throw new Error(bound.remote.reason);
  }
  const execution = executeEngineStatement(engine, testDialect, node, tables, {
    parameters: {},
    signal,
    lifetime: null,
    resultSize: null,
  });
  return {
    received: resultTable(await execution.result),
    inline: executeInMemoryPlan(bound.in_memory, tables, { parameters, program: null }),
    sent: sends.flatMap(({ name, message }) => (name === 'executeStatement' ? message : [])),
  };
}

const time: TimeContext = {
  window: { start: 0, end: 60_000 },
  effective: { start: 0, end: 60_000 },
  shiftMs: 0,
  timezone: 'UTC',
  timestampColumn: 'at',
};

/** A table with provenance, a time context, an ordering, and column metadata with and without a codec. */
const described = Table.fromArrays({
  at: [2, 1, 3],
  value: ['{"count":2}', '{"count":1}', '{"count":3}'],
  rank: [1, 2, 3],
})
  .withSource({ database: { query: { executed: 'original query' } } })
  .withMeta({ incomplete: true })
  .withTimeContext(time)
  .withOrdering([{ column: 'rank', direction: 'asc' }])
  .withColumnMeta({
    value: { codec: 'json', label: 'Value' },
    rank: { label: 'Rank', format: 'number' },
  });

it('reuses input metadata objects and omits values for keys the worker does not read', async () => {
  // A projection drops the ordering, which would rebuild the table metadata.
  const unordered = described.withOrdering([]);
  const { received, sent } = await viaWorker(
    unordered,
    'SELECT at, value, rank FROM t WHERE rank > 1',
  );
  expect({
    rows: received.toRecords(),
    meta: received.meta === unordered.meta,
    value: received.columnMeta.value === unordered.columnMeta.value,
    rank: received.columnMeta.rank === unordered.columnMeta.rank,
    sentValues: sent.filter((slot) =>
      ['Value', 'Rank', 'number', 'original query'].includes(slot as string),
    ),
  }).toEqual({
    rows: [
      { at: 1, value: { count: 1 }, rank: 2 },
      { at: 3, value: { count: 3 }, rank: 3 },
    ],
    meta: true,
    value: true,
    rank: true,
    sentValues: [],
  });
});

it.each([
  // Drops the time context's column pointer.
  'SELECT value, rank FROM t',
  'SELECT at, rank FROM t ORDER BY at DESC',
  'SELECT count(*) AS n FROM t',
  // An alias keeps all of its source column's metadata.
  'SELECT rank + 1 AS next, value AS body, rank AS position FROM t',
])('decodes the metadata that inline execution computes for %s', async (sql) => {
  const { received, inline } = await viaWorker(described, sql);
  expect({ meta: received.meta, columnMeta: received.columnMeta }).toEqual({
    meta: inline.meta,
    columnMeta: inline.columnMeta,
  });
});

it('sends a table with the default extraction to a worker', async () => {
  const { registry, run } = recordingRegistry();
  const execute = sqlWorker(registry);
  const tables = new Map([['t', Table.fromArrays({ value: [1n] }, { types: { value: int64() } })]]);
  const execution = execute(publishBoundInMemoryPlan(BOUND.slice), tables, {
    signal,
    lifetime: null,
    parameters: [],
  });
  await execution.run();
  expect({ mode: execution.mode, runs: run.mock.calls.length }).toEqual({
    mode: 'worker',
    runs: 1,
  });
});

/** The execution of `BOUND.slice` over two cells by an executor with the limit `inlineBelowCells`. */
function sliceOfTwoCells(inlineBelowCells: number) {
  const { registry, run } = recordingRegistry();
  const execute = sqlWorker(registry, { inlineBelowCells });
  const tables = new Map([
    ['t', Table.fromArrays({ value: [1n, 2n] }, { types: { value: int64() } })],
  ]);
  const execution = execute(publishBoundInMemoryPlan(BOUND.slice), tables, {
    signal,
    lifetime: null,
    parameters: [],
  });
  return { execution, run };
}

it('runs a plan that works on fewer cells than the limit on this thread', async () => {
  const { execution, run } = sliceOfTwoCells(3);
  const result = resultTable(await execution.run());
  expect({ mode: execution.mode, runs: run.mock.calls.length }).toEqual({
    mode: 'inline',
    runs: 0,
  });
  expect(result.toRecords()).toEqual([{ value: 1n }, { value: 2n }]);
});

it('sends a plan that works on as many cells as the limit to a worker', async () => {
  const { execution, run } = sliceOfTwoCells(2);
  await execution.run();
  expect({ mode: execution.mode, runs: run.mock.calls.length }).toEqual({
    mode: 'worker',
    runs: 1,
  });
});

it.each([false, true])(
  'offloads row operations and waits for capacity (full: %s)',
  async (full) => {
    const { registry, run } = recordingRegistry({ mode: 'worker', full });
    const execute = sqlWorker(registry);
    const tables = new Map([['t', Table.fromArrays({ value: [1, 2] })]]);
    const execution = execute(publishBoundInMemoryPlan(BOUND.filter), tables, {
      signal,
      lifetime: null,
      parameters: [],
    });
    await execution.run();
    expect(execution.mode).toBe('worker');
    expect(run).toHaveBeenCalledWith(expect.anything(), { signal, whenFull: 'wait' });
  },
);

it.each(['compute', 'filter', 'empty_slice', 'sort', 'aggregate', 'subquery'] as const)(
  'keeps empty-input row operations in the worker: %s',
  async (operation) => {
    const { registry, run } = recordingRegistry({ mode: 'worker', full: true });
    const execute = sqlWorker(registry);
    const tables = new Map([['t', Table.fromArrays({ value: [1] }).slice(0, 0)]]);
    const execution = execute(publishBoundInMemoryPlan(BOUND[operation]), tables, {
      signal,
      lifetime: null,
      parameters: [],
    });
    await execution.run();
    expect({ mode: execution.mode, submissions: run.mock.calls.length }).toEqual({
      mode: 'worker',
      submissions: 1,
    });
  },
);

/** Returns a table with nullable columns for every type supported by sized writers. */
function everyTypeTable(): Table {
  return Table.fromArrays(
    {
      value: [3n, 1n, 2n, 1n, null],
      name: ['c', 'a€', 'b', 'a€', null],
      small: [1, -2, 3, -2, null],
      wide: [2n ** 63n - 1n, 0n, 5n, 0n, null],
      ratio: [1.5, -0, NaN, -0, null],
      single: [0.25, 2, 3, 2, null],
      flag: [true, false, true, false, null],
      at: [1.7e12, 0, 1, 0, null],
    },
    {
      types: {
        value: int64(),
        small: int8(),
        wide: uint64(),
        single: float32(),
        at: timestamp(TimeUnit.MILLISECOND),
      },
    },
  );
}

it.each([false, true])(
  'detaches buffers built by a task and returns an independently stored result (arena: %s)',
  async (withArena) => {
    const arena = withArena
      ? new SQLWorkerArena(
          new SharedArena({
            budgetBytes: 1 << 20,
            segmentBytes: 1 << 20,
            minBlockBytes: 1024,
            outsideBytes: () => 0,
          }),
        )
      : null;
    const resources = arena?.resources() ?? null;
    try {
      const crossed: string[] = [];
      const { engine } = statementWorker({
        arena,
        access: resources === null ? null : openSQLWorkerArena(resources.data),
        served: (task, output) => {
          if (task !== 'executeStatement') {
            return;
          }
          const packet = sqlTablePacket(output.value);
          const sentBuffers =
            packet !== null && 'arrow' in packet
              ? [packet.arrow.metadata, ...packet.arrow.buffers]
              : [];
          // The scope closed before the task returned and left the output's buffers attached.
          expect(
            [...output.transferList, ...sentBuffers].filter(
              (buffer) => buffer instanceof ArrayBuffer && buffer.detached,
            ),
          ).toEqual([]);
          crossed.push(sqlResultBlock(output.value) === null ? 'packet' : 'arena');
        },
      });
      const source = everyTypeTable();
      const tables = new Map([['t', source]]);
      // Each `coalesce` is a computed column of its argument's type.
      const columns = ['value', 'name', 'small', 'wide', 'ratio', 'single', 'flag', 'at'];
      const node = testDialect.parseOrThrow(
        q.uncached,
        // `passed` is an input column that the result keeps.
        `SELECT ${columns.map((name) => `coalesce(${name}, ${name}) AS ${name}`).join(', ')}, t.value AS passed FROM t`,
      );
      const { plan: bound, parameters } = planInMemoryQuery(
        node,
        inMemorySchemas(tables),
        {},
        testDialect,
      );
      if (!isInMemoryPlan(bound)) {
        throw new Error(bound.remote.reason);
      }
      const built: boolean[] = [];
      const recorded = vi.spyOn(TableBufferScope.prototype, 'record');
      const rows: Record<string, unknown>[][] = [];
      // The worker plans and runs the statement of each execution.
      for (let execution = 0; execution < 2; execution++) {
        const { result } = executeEngineStatement(engine, testDialect, node, tables, {
          parameters: {},
          signal,
          lifetime: null,
          resultSize: null,
        });
        rows.push(resultTable(await result).toRecords());
      }
      for (const [storage] of recorded.mock.calls) {
        visitArrowColumnViews(storage, ({ buffer }) => {
          if (buffer instanceof ArrayBuffer) {
            built.push(buffer.detached || buffer.byteLength === 0);
          }
        });
      }
      recorded.mockRestore();
      const expected = executeInMemoryPlan(bound.in_memory, tables, {
        parameters,
        program: null,
      }).toRecords();
      const storage = withArena ? 'arena' : 'packet';
      expect({
        rows,
        crossed,
        open: TableBufferScope.open,
        input: source.toRecords().length,
      }).toEqual({
        rows: [expected, expected],
        crossed: [storage, storage],
        open: null,
        input: 5,
      });
      expect(built.length).toBeGreaterThan(0);
      expect(built).toEqual(built.map(() => true));
    } finally {
      resources?.dispose();
      arena?.dispose();
    }
  },
);

it('checks cancellation before it runs a column selection on this thread', async () => {
  const { registry, run } = recordingRegistry();
  const execute = sqlWorker(registry);
  const tables = new Map([['t', Table.fromArrays({ value: [1] })]]);
  const plan = publishBoundInMemoryPlan(BOUND.project);
  const execution = execute(plan, tables, {
    signal,
    lifetime: null,
    parameters: [],
  });
  expect({
    mode: execution.mode,
    rows: resultTable(await execution.run()).toRecords(),
  }).toEqual({ mode: 'inline', rows: [{ value: 1 }] });
  expect(() =>
    execute(plan, tables, {
      lifetime: null,
      signal: AbortSignal.abort(),
      parameters: [],
    }).run(),
  ).toThrow(expect.objectContaining({ name: 'AbortError' }));
  expect(run).not.toHaveBeenCalled();
});

it('queues published database buffers without detaching the input', () => {
  const { registry, definitions } = recordingRegistry();
  sqlWorker(registry);
  const retained = Table.fromArrowIPC(
    encodeArrowIPC(Table.fromArrays({ value: [1n] }, { types: { value: int64() } }).toArrow()),
  );
  const encoded = definitions[0]!.encode({
    lifetime: null,
    plan: publishBoundInMemoryPlan(BOUND.slice),
    tables: new Map([['t', retained]]),
    parameters: [],
    acquisition: null,
  });
  expect({
    retained: (encoded.value as SQLWorkerMessage).includes(retained.toArrowPacket(true)),
    transfers: encoded.transferList,
  }).toEqual({ retained: true, transfers: [] });
});

/**
 * A registry whose worker task encodes each input and answers through
 * `answer`, which receives the number of the call.
 */
function answeringRegistry(answer: (call: number) => SQLWorkerOutput) {
  let calls = 0;
  const registry: WorkerTaskRegistry = {
    register: (_kind, definition) => {
      const sql: WorkerTaskDefinition<SQLWorkerInput, Table, SQLWorkerMessage, SQLWorkerOutput> =
        definition as never;
      return {
        mode: 'worker',
        full: false,
        run: async (input: SQLWorkerInput) => {
          const encoded = sql.encode(input);
          try {
            return sql.decode(answer(++calls), input);
          } finally {
            encoded.release?.();
          }
        },
      } as never;
    },
  };
  return registry;
}

it('pins the inputs of a run until its task settles, also when the task fails', async () => {
  const arena = new SQLWorkerArena(
    new SharedArena({
      budgetBytes: 1 << 20,
      segmentBytes: 1 << 20,
      minBlockBytes: 1024,
      outsideBytes: () => 0,
    }),
  );
  try {
    const pinned: number[] = [];
    const execute = sqlWorker(
      answeringRegistry((call) => {
        pinned.push(arena.publications.stats().pinned);
        if (call === 2) {
          throw new Error('The worker failed');
        }
        return encodeSQLResult(Table.fromArrays({ id: [2] })).value;
      }),
      { arena },
    );
    const t = Table.fromArrays({ id: [1, 2] });
    const u = Table.fromArrays({ id: [2, 3] });
    const both = new Map([
      ['t', t],
      ['u', u],
    ]);
    // `SELECT * FROM t UNION ALL SELECT * FROM u`.
    const plan = publishBoundInMemoryPlan({
      source: {
        union_all: {
          arms: [
            { source: T, operations: [] },
            { source: { external_table: { name: 'u', alias: null } }, operations: [] },
          ],
          columns: [{ output: 'id', type: scalarValueType('number') }],
        },
      },
      operations: [],
    });
    const run = async (tables: ReadonlyMap<string, Table>) =>
      execute(plan, tables, { signal, lifetime: null, parameters: [] }).run();
    const rows = resultTable(await run(both)).toRecords();
    await expect(run(both)).rejects.toThrow('The worker failed');
    await expect(run(new Map([['t', t]]))).rejects.toThrow('Missing SQL input table: u');
    const { pinned: after, pins, publications, results } = arena.publications.stats();
    expect({
      rows,
      pinned,
      after,
      pins,
      publications,
      results,
      allocated: arena.arena.stats().allocatedBytes,
    }).toEqual({
      rows: [{ id: 2 }],
      pinned: [2, 2],
      after: 0,
      pins: 4,
      publications: 2,
      // Each run freed its result block; the two input blocks stay published.
      results: 0,
      allocated: 2 * 1024,
    });
  } finally {
    arena.dispose();
  }
});

it('runs the second of two kept plans of one root hash in a worker with the kept plan of the first', async () => {
  const table = q.table();
  const regions = new ExecutionRegions();
  const driver = {
    queryDialect: testDialect,
    render: testDialect.render.bind(testDialect),
    bind: bindMockStatement,
  };
  const u = q.uncached;
  // `SELECT value * 2 AS doubled FROM t WHERE value > <bound>`
  const statement = (bound: number) =>
    u.select({
      items: [u.selectItemAs('doubled', u.binary(u.ident('value'), { multiply: {} }, u.number(2)))],
      from: u.ident('t'),
      where: u.binary(u.ident('value'), { greater_than: {} }, u.param(undefined, bound, 'int64')),
    });
  const plans = [1, 2].map((bound) =>
    preparedStatementOf(driver, compiledStatementOf(statement(bound), {}, table), regions),
  );
  const { engine } = statementWorker();
  const tables = new Map([['t', Table.fromArrays({ value: [1, 2, 3] })]]);
  const execute = async (index: number) => {
    const planned = plans[index]!;
    using opened = planned.open(regions);
    const run = engine.execute(
      {
        ast: opened.ast(planned.values),
        settings: testDialect.inMemoryStatements.settings,
      },
      tables,
      { signal, lifetime: null, resultSize: null },
    );
    return resultTable(await run.run()).toRecords();
  };
  const counts = new NodeCounts();
  enableNodeAccounting(counts);
  try {
    const first = await execute(0);
    const firstCounts = counts.engine.take();
    const second = await execute(1);
    const secondCounts = counts.engine.take();
    expect({
      shared: plans[0]!.kept === plans[1]!.kept,
      rows: [first, second],
      first: {
        plannings: firstCounts.plannings.total,
        programs: firstCounts.fragmentPrograms.planned > 0,
        kept: firstCounts.keptPlans,
      },
      // The second statement has the root of the first and values that plan the same way, so it
      // runs the kept plan with its own value and reads no record.
      second: {
        plannings: secondCounts.plannings.total,
        programs: secondCounts.fragmentPrograms,
        kept: secondCounts.keptPlans,
      },
    }).toEqual({
      shared: true,
      rows: [[{ doubled: 4 }, { doubled: 6 }], [{ doubled: 6 }]],
      first: {
        plannings: 1,
        programs: true,
        kept: { plannings: 1, planningUses: 0, cachedPlans: 1, cachedPlanHits: 0 },
      },
      second: {
        plannings: 0,
        programs: { found: 0, planned: 0 },
        kept: { plannings: 0, planningUses: 1, cachedPlans: 0, cachedPlanHits: 1 },
      },
    });
  } finally {
    disableNodeAccounting();
    regions[Symbol.dispose]();
    table[Symbol.dispose]();
  }
});

it('runs two kept plans that differ only in a literal slot value with one kept plan, with their own results', async () => {
  const table = q.table();
  const regions = new ExecutionRegions();
  const driver = {
    queryDialect: testDialect,
    render: testDialect.render.bind(testDialect),
    bind: bindMockStatement,
  };
  const u = q.uncached;
  // A select item template has an identifier slot, so it composes inline with its threshold.
  const above = q.template(
    'select_item',
    { alias: 'unqualified_identifier', bound: 'number' },
    ({ alias, bound }, tq) =>
      tq.aliasedSelectItem(
        tq.selectItem(tq.binary(tq.ident('value'), { greater_than: {} }, bound)),
        alias,
      ),
  );
  const statement = (bound: number) =>
    u.select({
      items: [above.bind({ alias: u.unqualifiedIdentifier('over'), bound: u.number(bound) })],
      from: u.ident('t'),
    });
  const plans = [1, 2].map((bound) =>
    preparedStatementOf(driver, compiledStatementOf(statement(bound), {}, table), regions),
  );
  const { engine } = statementWorker();
  const tables = new Map([['t', Table.fromArrays({ value: [1, 2, 3] })]]);
  const execute = async (index: number) => {
    const planned = plans[index]!;
    using opened = planned.open(regions);
    const run = engine.execute(
      {
        ast: opened.ast(planned.values),
        settings: testDialect.inMemoryStatements.settings,
      },
      tables,
      { signal, lifetime: null, resultSize: null },
    );
    return resultTable(await run.run()).toRecords();
  };
  const counts = new NodeCounts();
  enableNodeAccounting(counts);
  try {
    const first = await execute(0);
    const firstCounts = counts.engine.take();
    const second = await execute(1);
    const secondCounts = counts.engine.take();
    expect({
      shared: plans[0]!.kept === plans[1]!.kept,
      values: plans.map((planned) => planned.values),
      rows: [first, second],
      first: { plannings: firstCounts.plannings.total, kept: firstCounts.keptPlans },
      second: {
        plannings: secondCounts.plannings.total,
        programs: secondCounts.fragmentPrograms,
        kept: secondCounts.keptPlans,
      },
    }).toEqual({
      shared: true,
      values: [['1'], ['2']],
      rows: [
        [{ over: 0 }, { over: 1 }, { over: 1 }],
        [{ over: 0 }, { over: 0 }, { over: 1 }],
      ],
      first: {
        plannings: 1,
        kept: { plannings: 1, planningUses: 0, cachedPlans: 1, cachedPlanHits: 0 },
      },
      // Both values are number text of one literal type, so they plan and type the same way.
      second: {
        plannings: 0,
        programs: { found: 0, planned: 0 },
        kept: { plannings: 0, planningUses: 1, cachedPlans: 0, cachedPlanHits: 1 },
      },
    });
  } finally {
    disableNodeAccounting();
    regions[Symbol.dispose]();
    table[Symbol.dispose]();
  }
});
