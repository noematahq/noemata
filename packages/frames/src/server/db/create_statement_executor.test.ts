import { setTimeout as sleep } from 'node:timers/promises';
import { int32, utf8 } from '@uwdata/flechette';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeAST } from '@noemata/clickhouse-sql/ast_encode.ts';
import {
  clickHouseEngineSettings,
  type ClickHouseEngineSettings,
} from '@noemata/clickhouse-sql/engine/clickhouse_engine_settings.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { parse } from '@noemata/clickhouse-sql/parser.ts';
import { placeholderValues } from '@noemata/clickhouse-sql/testing/fragment_planner_views.ts';
import { boundStatementAST } from '@noemata/sql/testing/bound_statement_ast.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { ASTRegionDisposedError, ASTStaleFragmentError } from '@noemata/sql/ast/ast_errors.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { AST_DISPOSE_REGIONS } from '@noemata/sql/ast/ast_region_sync.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { countDisposalListeners } from '@noemata/sql/ast/testing/disposal_listeners.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { isAbortError } from '@noemata/std/abort.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { Table } from '@noemata/table/table.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import {
  CallingThreadInMemoryEngine,
  type InMemoryEngineStatement,
} from '../../shared/db/in_memory_engine.ts';
import type { InMemoryExecution } from '../../shared/db/in_memory_executor.ts';
import { isInMemoryRefusal } from '../../shared/db/in_memory_statement_program.ts';
import { registerStatementTasks } from '../../shared/db/register_statement_tasks.ts';
import { SQLWorkerArena } from '../../shared/db/sql_worker_arena.ts';
import { recordingRegistry } from './testing/recording_registry.ts';

const filename = new URL('./sql_worker.ts', import.meta.url);
const DIALECTS = { clickhouse: CLICKHOUSE_STATEMENT_AST };
const RULES = { clickhouse: CLICKHOUSE_IN_MEMORY_RULES };
const settings = clickHouseEngineSettings({
  join_default_strictness: 'ALL',
  join_use_nulls: 0,
  count_distinct_implementation: 'uniqExact',
});
const lifetimes: AbortController[] = [];
const pools: WorkerPoolManager[] = [];

afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) {
    lifetime.abort();
  }
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
});

const users = Table.fromArrays(
  {
    id: [1, 2, 3, 4, 5],
    name: ['alice', 'bob', 'charlie', 'diana', 'eve'],
    team: [1, 2, 1, 2, 3],
    age: [30, 25, 35, 28, 41],
  },
  { types: { id: int32(), name: utf8(), team: int32(), age: int32() } },
);
const teams = Table.fromArrays(
  { id: [1, 2], title: ['core', 'data'] },
  { types: { id: int32(), title: utf8() } },
);
const TABLES = new Map([
  ['users', users],
  ['teams', teams],
]);

/** A table of `count` rows whose `key` has three values, so a self-join on `key` has `count`² / 3 rows. */
function rows(count: number): Table {
  return Table.fromArrays(
    {
      id: Array.from({ length: count }, (_, index) => index),
      key: Array.from({ length: count }, (_, index) => index % 3),
    },
    { types: { id: int32(), key: int32() } },
  );
}

/** A self-join that keeps a worker busy for longer than the test waits before it aborts. */
const SLOW =
  'SELECT a.key AS key, count() AS n FROM big AS a INNER JOIN big AS b ON a.key = b.key GROUP BY key ORDER BY key';

/**
 * The in-memory engine of ClickHouse over a pool of `threads` SQL workers,
 * or over a disabled pool for `0`; the engine on the calling thread that
 * the tests compare with; the name of each task and control that the pool
 * sent to a worker since the last call of `sends`; the ID of each region
 * whose disposal was posted to a worker since the last call of
 * `disposals`; and `end`, which ends the pool.
 */
function engines(
  threads: number,
  options: { inlineBelowCells?: number; arena?: SQLWorkerArena | null } = {},
) {
  const arena = options.arena ?? null;
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    { enabled: threads > 0, kinds: { sql: { max_threads: Math.max(threads, 1), max_queue: 64 } } },
    {
      backend: nativeWorkerBackend,
      signal: lifetime.signal,
      resources: (kind) => (kind === 'sql' && arena !== null ? arena.resources : null),
    },
  );
  lifetimes.push(lifetime);
  pools.push(pool);
  const { registry, sent } = recordingRegistry(pool);
  let sendsRead = 0;
  let disposalsRead = 0;
  const tasks = registerStatementTasks(registry, {
    filename,
    dialects: DIALECTS,
    arena,
    rules: RULES,
    signal: lifetime.signal,
  });
  const engine = tasks.engine({
    name: 'clickhouse',
    dialect: CLICKHOUSE_STATEMENT_AST,
    inlineBelowCells: options.inlineBelowCells ?? 0,
  });
  const calling = new CallingThreadInMemoryEngine({
    dialect: CLICKHOUSE_STATEMENT_AST,
    rules: RULES,
  });
  const execute = (
    statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
    tables: ReadonlyMap<string, Table> = TABLES,
    signal = lifetime.signal,
  ) => engine.execute(statement, tables, { signal, lifetime: null, resultSize: null });
  return {
    tasks,
    engine,
    execute,
    end: () => lifetime.abort(),
    /** The outcome of `statement` in the pool's engine. */
    run: (
      statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
      tables: ReadonlyMap<string, Table> = TABLES,
    ) => outcome(execute(statement, tables)),
    /** The outcome of `statement` in the engine on the calling thread. */
    expected: (
      statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
      tables: ReadonlyMap<string, Table> = TABLES,
    ) =>
      outcome(
        calling.execute(statement, tables, {
          signal: lifetime.signal,
          lifetime: null,
          resultSize: null,
        }),
      ),
    sends: () => {
      const sends = sent.slice(sendsRead).map(({ name }) => name);
      sendsRead = sent.length;
      return sends;
    },
    disposals: () => {
      const disposals = sent
        .slice(disposalsRead)
        .flatMap(({ name, value }) => (name === AST_DISPOSE_REGIONS ? (value as number[]) : []));
      disposalsRead = sent.length;
      return disposals;
    },
  };
}

/** The statement AST of `sql`, encoded from its parse into `region`, with `parameters` by name. */
function statementOf(
  region: ASTRegion,
  sql: string,
  parameters: Readonly<Record<string, unknown>> = {},
): InMemoryEngineStatement<ClickHouseEngineSettings> {
  const ast = boundStatementAST(
    encodeAST(new ASTWriter(region), parse(sql)),
    region,
    [region],
    placeholderValues(sql, parameters),
  );
  return { ast, settings };
}

/** The columns and the rows of the result table of `execution`, or its refusal. */
async function outcome(execution: InMemoryExecution): Promise<unknown> {
  const result = await execution.run();
  if (isInMemoryRefusal(result)) {
    return { refused: result.refused };
  }
  return {
    columns: result.toArrow().schema.fields.map(({ name, type, nullable }) => ({
      name,
      type: type.typeId,
      nullable,
    })),
    rows: result.toRecords(),
  };
}

const STATEMENTS = [
  { name: 'a projection and a filter', sql: 'SELECT id, name FROM users WHERE age > 26' },
  {
    name: 'an aggregation',
    sql: 'SELECT team, count() AS n, sum(age) AS total FROM users GROUP BY team ORDER BY team',
  },
  {
    name: 'a join',
    sql: 'SELECT u.name AS name, t.title AS title FROM users AS u INNER JOIN teams AS t ON u.team = t.id',
  },
  {
    name: 'a parameter',
    sql: 'SELECT id, age + {step:Int64} AS next FROM users WHERE age > {low:Int64}',
    parameters: { step: 2, low: 27 },
  },
  {
    name: 'a UNION ALL',
    sql: 'SELECT id FROM users WHERE age > 30 UNION ALL SELECT id FROM users WHERE age < 26',
  },
  {
    name: 'a window',
    sql: 'SELECT id, row_number() OVER (PARTITION BY team ORDER BY age) AS n FROM users',
  },
];

/** The control that brings a worker's kept regions up to date, and the execution after it. */
const SYNCED = ['syncRegions', 'executeStatement'];
const EXECUTED = ['executeStatement'];
const FILTERED = 'SELECT id, age + 1 AS next FROM users WHERE age > 26';

describe.each([
  ['shared', true],
  ['plain', false],
] as const)('executing in a worker from %s regions', (_mode, shared) => {
  it('returns the tables of the engine on the calling thread, from a worker that starts without the region', async () => {
    using region = createRegionOf(shared, true);
    const { execute, run, expected } = engines(1);
    const statements = STATEMENTS.map(({ sql, parameters }) =>
      statementOf(region, sql, parameters),
    );

    const modes = statements.map((statement) => execute(statement).mode);
    const results: unknown[] = [];
    for (const statement of statements) {
      results.push(await run(statement));
    }
    const fromCallingThread = await Promise.all(statements.map((statement) => expected(statement)));
    expect({
      modes,
      results: Object.fromEntries(STATEMENTS.map(({ name }, index) => [name, results[index]])),
      tables: results.every((result) => (result as { rows?: unknown[] }).rows !== undefined),
    }).toEqual({
      modes: STATEMENTS.map(() => 'worker'),
      results: Object.fromEntries(
        STATEMENTS.map(({ name }, index) => [name, fromCallingThread[index]]),
      ),
      tables: true,
    });
  });

  it('syncs a worker without the kept regions in a control before sending each execution task', async () => {
    using region = createRegionOf(shared, true);
    const { run, expected, sends } = engines(1);
    const statement = statementOf(region, FILTERED);

    const cold = { result: await run(statement), sends: sends() };
    // The worker plans the second execution with the programs it kept for the region.
    const warm = { result: await run(statement), sends: sends() };
    const appended = statementOf(region, 'SELECT name FROM users WHERE team = 1');
    const gained = { result: await run(appended), sends: sends() };
    expect({ cold, warm, gained, chunks: region.indexCount }).toEqual({
      cold: { result: await expected(statement), sends: SYNCED },
      warm: { result: cold.result, sends: EXECUTED },
      // A worker reads the appended words of a shared chunk in place.
      gained: { result: await expected(appended), sends: shared ? EXECUTED : SYNCED },
      chunks: 1,
    });
  });

  it('syncs a kept region once for the executions that start together, also after a write to the region', async () => {
    using region = createRegionOf(shared, true);
    const { run, expected, sends } = engines(1);
    const together = async (from: number) => {
      const statements = Array.from({ length: 8 }, (_, index) =>
        statementOf(region, `SELECT id, age + ${from + index} AS next FROM users WHERE age > 26`),
      );
      const results = await Promise.all(statements.map((statement) => run(statement)));
      return { statements, results, sends: sends() };
    };
    const cold = await together(0);
    const written = await together(8);
    const fromCallingThread = (statements: InMemoryEngineStatement<ClickHouseEngineSettings>[]) =>
      Promise.all(statements.map((statement) => expected(statement)));
    const executed = Array.from({ length: 8 }, () => 'executeStatement');

    expect({
      cold: { results: cold.results, sends: cold.sends },
      written: { results: written.results, sends: written.sends },
    }).toEqual({
      cold: {
        results: await fromCallingThread(cold.statements),
        sends: ['syncRegions', ...executed],
      },
      written: {
        results: await fromCallingThread(written.statements),
        // A worker reads the appended words of a shared chunk in place.
        sends: shared ? executed : ['syncRegions', ...executed],
      },
    });
  });

  it('runs a statement with a parameter value that cannot be cloned on the calling thread, and keeps the worker', async () => {
    using region = createRegionOf(shared, true);
    const { execute, run, expected, sends } = engines(1);
    const warm = statementOf(region, FILTERED);
    const reading = statementOf(region, 'SELECT id FROM users WHERE age > {low:Int64}');
    await run(warm);
    sends();
    const VALUES = {
      'a function': () => 1,
      'a symbol': Symbol('low'),
      'an object with a function property': { low: () => 1 },
    };
    const outcomeOf = (pending: Promise<unknown>) =>
      pending.catch((error: unknown) => ({ thrown: (error as Error).name }));

    const results: Record<string, unknown> = {};
    const fromCallingThread: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(VALUES)) {
      const read: InMemoryEngineStatement<ClickHouseEngineSettings> = {
        ast: { ...reading.ast, parameters: [value] },
        settings,
      };
      const unused: InMemoryEngineStatement<ClickHouseEngineSettings> = {
        // A position that no record of the statement reads.
        ast: { ...warm.ast, parameters: [...warm.ast.parameters, value] },
        settings,
      };
      results[name] = {
        modes: [execute(read).mode, execute(unused).mode],
        read: await outcomeOf(run(read)),
        unused: await outcomeOf(run(unused)),
        sends: sends(),
      };
      fromCallingThread[name] = {
        modes: ['worker', 'worker'],
        read: await outcomeOf(expected(read)),
        unused: await outcomeOf(expected(unused)),
        // Each task was encoded once, and the clone of its message failed.
        sends: [...EXECUTED, ...EXECUTED],
      };
    }
    expect({
      results,
      tables: Object.values(results).every(
        (result) => (result as { unused: { rows?: unknown[] } }).unused.rows !== undefined,
      ),
      next: [await run(warm), sends()],
    }).toEqual({
      results: fromCallingThread,
      tables: true,
      next: [await expected(warm), EXECUTED],
    });
  });

  it('executes a statement that lists a region twice as the calling thread does', async () => {
    using kept = createRegionOf(shared, true);
    using temporary = createRegionOf(shared, false);
    const { run, expected, sends } = engines(1);
    const twice = (
      statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
    ): InMemoryEngineStatement<ClickHouseEngineSettings> => ({
      ...statement,
      ast: { ...statement.ast, regions: [...statement.ast.regions, ...statement.ast.regions] },
    });
    const ofRun = twice(statementOf(temporary, FILTERED));
    const ofKept = twice(statementOf(kept, FILTERED));

    expect({
      run: await run(ofRun),
      kept: await run(ofKept),
      sends: sends(),
    }).toEqual({
      run: await expected(ofRun),
      kept: await expected(ofKept),
      sends: [...EXECUTED, ...SYNCED],
    });
  });

  it('sends a statement of a run region that references a kept fragment once', async () => {
    using kept = createRegionOf(shared, true);
    using run = createRegionOf(shared, false);
    const { run: execute, expected, sends } = engines(1);
    const body = statementOf(kept, FILTERED);
    await execute(body);
    sends();

    const results: unknown[] = [];
    for (let round = 0; round < 2; round++) {
      run.reset();
      const reference: InMemoryEngineStatement<ClickHouseEngineSettings> = {
        ast: {
          root: new ASTWriter(run).fragment((writer) => writer.reference(body.ast.root), null),
          regions: [run, kept],
          parameters: [],
        },
        settings,
      };
      results.push(await execute(reference));
    }
    expect({ results, sends: sends() }).toEqual({
      results: [await expected(body), await expected(body)],
      sends: [...EXECUTED, ...EXECUTED],
    });
  });

  it('returns the refusal of the planner and of a table without an inline input through run', async () => {
    using region = createRegionOf(shared, true);
    const { execute, run } = engines(1);
    const distinct = statementOf(region, 'SELECT DISTINCT id FROM users');
    const missing = statementOf(region, 'SELECT id FROM events');

    expect({
      modes: [execute(distinct).mode, execute(missing).mode],
      distinct: await run(distinct),
      missing: await run(missing),
    }).toEqual({
      modes: ['worker', 'worker'],
      distinct: {
        refused: {
          keyword: 'distinct',
          reason: 'DISTINCT is not supported in memory',
          refusals: [],
        },
      },
      missing: {
        refused: {
          keyword: 'not_external_table',
          reason: 'table "events" is not an external in-memory table',
          refusals: [],
        },
      },
    });
  });

  it('refuses a statement of a disposed kept region, and sends the next execution task after the disposal control', async () => {
    using kept = createRegionOf(shared, true);
    const disposed = createRegionOf(shared, true);
    const { execute, run, expected, sends } = engines(1);
    const survivor = statementOf(kept, FILTERED);
    const gone = statementOf(disposed, 'SELECT id FROM users');
    await run(survivor);
    await run(gone);
    sends();
    disposed[Symbol.dispose]();

    const error: unknown = await Promise.resolve(execute(gone).run()).catch(
      (caught: unknown) => caught,
    );
    expect({
      refused: ASTRegionDisposedError.is(error),
      result: await run(survivor),
      sends: sends(),
    }).toEqual({
      refused: true,
      result: await expected(survivor),
      sends: ['disposeRegions', ...EXECUTED],
    });
  });

  it('sends the disposal of a kept region to the worker at the disposal, without a further statement', async () => {
    using kept = createRegionOf(shared, true);
    const gone = createRegionOf(shared, true);
    const { run, expected, sends, disposals } = engines(1);
    const survivor = statementOf(kept, FILTERED);
    await run(survivor);
    await run(statementOf(gone, 'SELECT id FROM users'));
    sends();
    const before = disposals();
    // The owner of the region tells the engine nothing.
    gone[Symbol.dispose]();

    const reported = sends();
    const listed = disposals();
    const next = { result: await run(survivor), sends: sends(), disposals: disposals() };
    expect({ before, reported, listed, next }).toEqual({
      before: [],
      reported: ['disposeRegions'],
      listed: [gone.id],
      next: { result: await expected(survivor), sends: EXECUTED, disposals: [] },
    });
  });

  it('rejects a statement whose region is disposed before the worker reads it, and ends one that the worker is running with a stale read or with the result of its copy', async () => {
    using kept = createRegionOf(shared, true);
    const early = createRegionOf(shared, true);
    const late = createRegionOf(shared, true);
    const { execute, run, expected } = engines(1);
    const quick = statementOf(kept, FILTERED);
    await run(quick);
    const big = new Map([['big', rows(6_000)]]);
    const caught = (execution: InMemoryExecution) =>
      Promise.resolve(execution.run()).then(
        () => 'result',
        (error: unknown) => (error as Error).name,
      );

    // The region is disposed before the run encodes its task.
    const unread = caught(execute(statementOf(early, 'SELECT id FROM users')));
    early[Symbol.dispose]();

    const slow = statementOf(late, SLOW);
    await run(statementOf(late, 'SELECT id FROM users'));
    const running = caught(execute(slow, big));
    await sleep(40);
    late[Symbol.dispose]();

    expect({
      unread: await unread,
      // A worker reads a shared region in place and finds the root freed after it ran the
      // statement. A plain region is the worker's own copy, which it reads to the end.
      running: await running,
      afterwards: await run(quick),
    }).toEqual({
      unread: new ASTRegionDisposedError(0).name,
      running: shared ? new ASTStaleFragmentError(0).name : 'result',
      afterwards: await expected(quick),
    });
  });

  it('rejects a run that is aborted before it starts, and runs the others with one region sync', async () => {
    using region = createRegionOf(shared, true);
    const { execute, run, expected, sends } = engines(1);
    const statements = ['age > 26', 'age > 27', 'age > 28'].map((condition) =>
      statementOf(region, `SELECT id FROM users WHERE ${condition}`),
    );
    const controller = new AbortController();

    const first = run(statements[0]!);
    const aborted = Promise.resolve(execute(statements[1]!, TABLES, controller.signal).run()).catch(
      (caught: unknown) => caught,
    );
    const waiting = run(statements[2]!);
    controller.abort();
    const error = await aborted;
    const results = [await first, await waiting];
    const together = sends();
    const afterwards = { result: await run(statements[1]!), sends: sends() };

    expect({ abort: isAbortError(error), results, together, afterwards }).toEqual({
      abort: true,
      results: [await expected(statements[0]!), await expected(statements[2]!)],
      // One region sync before the first execution, and no send of the aborted run.
      together: [...SYNCED, ...EXECUTED],
      afterwards: { result: await expected(statements[1]!), sends: EXECUTED },
    });
  });

  it('rejects an aborted execution with the abort error, and syncs the whole region to the worker that replaced the aborted one', async () => {
    using kept = createRegionOf(shared, true);
    const { execute, run, expected, sends } = engines(1);
    const slow = statementOf(kept, SLOW);
    const quick = statementOf(kept, FILTERED);
    await run(quick);
    sends();

    const controller = new AbortController();
    const pending = Promise.resolve(
      execute(slow, new Map([['big', rows(6_000)]]), controller.signal).run(),
    );
    await sleep(40);
    controller.abort();
    const error: unknown = await pending.catch((caught: unknown) => caught);
    const aborted = sends();
    // The pool ended the worker that ran the aborted task, and its replacement has no region.
    const replaced = { result: await run(quick), sends: sends() };
    const warm = { result: await run(quick), sends: sends() };
    expect({ abort: isAbortError(error), aborted, replaced, warm }).toEqual({
      abort: true,
      aborted: EXECUTED,
      replaced: { result: await expected(quick), sends: SYNCED },
      warm: { result: replaced.result, sends: EXECUTED },
    });
  });

  it('executes concurrent statements on two workers that each start without the region', async () => {
    using region = createRegionOf(shared, true);
    const { run, expected, sends } = engines(2);
    const statements = Array.from({ length: 16 }, (_, index) =>
      statementOf(region, `SELECT id, age + ${index} AS next FROM users WHERE age > ${20 + index}`),
    );

    const results = await Promise.all(statements.map((statement) => run(statement)));
    const sent = sends();
    expect({
      results,
      // Each start of an execution is one task, and the pool starts a task again when it moves it
      // to an idle worker. Each worker receives the region in at most one control.
      tasks: sent.filter((send) => send === 'executeStatement').length >= 16,
      syncs: sent.filter((send) => send === 'syncRegions').length <= 2,
    }).toEqual({
      results: await Promise.all(statements.map((statement) => expected(statement))),
      tasks: true,
      syncs: true,
    });
  });
});

it('removes the listeners of its sender and of its calling-thread engine from a region when the pool ends', async () => {
  const region = createRegionOf(false, true);
  const listeners = countDisposalListeners(region);
  const { run, end, sends } = engines(1, { inlineBelowCells: 100 });
  const statement = statementOf(region, 'SELECT id FROM users');
  // The first execution runs on the calling thread, and the second in the worker.
  await run(statement);
  await run(statement, new Map([...TABLES, ['big', rows(100)]]));
  sends();
  const followed = { ...listeners };
  end();
  region[Symbol.dispose]();
  expect({ followed, listeners, sends: sends() }).toEqual({
    followed: { added: 2, removed: 0, called: 0 },
    listeners: { added: 2, removed: 2, called: 0 },
    sends: [],
  });
});

describe('executing on the calling thread', () => {
  it('runs a statement with fewer cells than the threshold inline, and every statement of a disabled pool', async () => {
    using region = createRegionOf(false, true);
    const below = engines(1, { inlineBelowCells: 25 });
    const at = engines(1, { inlineBelowCells: 24 });
    const disabled = engines(0);
    const statement = statementOf(region, FILTERED);
    const result = await below.expected(statement);

    expect({
      cells: users.numRows * users.numCols + teams.numRows * teams.numCols,
      below: [below.execute(statement).mode, await below.run(statement), below.sends()],
      at: [at.execute(statement).mode, await at.run(statement), at.sends()],
      disabled: [disabled.execute(statement).mode, await disabled.run(statement), disabled.sends()],
    }).toEqual({
      cells: 24,
      below: ['inline', result, []],
      at: ['worker', result, SYNCED],
      disabled: ['inline', result, []],
    });
  });

  it('throws the abort error when the signal is aborted before the execution', () => {
    using region = createRegionOf(false, true);
    const { execute } = engines(1);
    const controller = new AbortController();
    controller.abort();
    let thrown: unknown;
    try {
      execute(statementOf(region, FILTERED), TABLES, controller.signal);
    } catch (error) {
      thrown = error;
    }
    expect(isAbortError(thrown)).toBe(true);
  });
});

it('executes over tables that an arena publishes, and returns the result from its result block', async () => {
  const arena = new SQLWorkerArena(
    new SharedArena({
      budgetBytes: 256 << 10,
      segmentBytes: 256 << 10,
      minBlockBytes: 1024,
      outsideBytes: () => 0,
    }),
  );
  using region = createRegionOf(true, true);
  const { run, expected } = engines(1, { arena });
  const statement = statementOf(
    region,
    'SELECT key, count() AS n FROM big GROUP BY key ORDER BY key',
  );
  const tables = new Map([['big', rows(300)]]);

  expect({
    results: [await run(statement, tables), await run(statement, tables)],
    publications: arena.publications.stats().publications,
    // Each run released its acquisition, and its result block, once its task settled.
    pinned: arena.publications.stats().pinned,
    resultBlocks: arena.publications.stats().results,
    copied: arena.stats().copiedBytes > 0,
    liveBlocks: arena.arena.stats().liveBlocks,
    spills: [arena.publications.stats().spills, arena.stats().spilledBytes.result],
  }).toEqual({
    results: [await expected(statement, tables), await expected(statement, tables)],
    publications: 1,
    pinned: 0,
    resultBlocks: 0,
    copied: true,
    liveBlocks: 1,
    spills: [
      { unaligned: 0, oversized: 0, exhausted: 0, fragmented: 0 },
      { oversized: 0, exhausted: 0, fragmented: 0, overflow: 0, unaligned: 0 },
    ],
  });
});

it('refuses an engine whose dialect entry is not the one its tasks were registered with', () => {
  const { tasks } = engines(1);
  let thrown: unknown;
  try {
    tasks.engine({
      name: 'clickhouse',
      dialect: { ...CLICKHOUSE_STATEMENT_AST },
      inlineBelowCells: 0,
    });
  } catch (error) {
    thrown = error;
  }
  expect(WorkerPoolError.is(thrown)).toBe(true);
});
