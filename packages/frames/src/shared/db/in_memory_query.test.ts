import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { context as otelContext, metrics, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { EngineCounts, StatementSource } from '@noemata/sql/engine/engine_accounting.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import {
  METRIC_DB_IN_MEMORY_DURATION,
  METRIC_DB_QUERY_PLAN_COUNT,
  resetMeterCache,
} from '@noemata/telemetry';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  ATTR_DB_QUERY_TEXT,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME,
  ATTR_NOEMATA_DB_IN_MEMORY_REFUSAL_REASON,
  ATTR_NOEMATA_DB_IN_MEMORY_SKIP_REASON,
  ATTR_NOEMATA_DB_PLAN,
  ATTR_NOEMATA_WORKER_MODE,
} from '@noemata/telemetry/semconv';
import { ASTStaleFragmentError } from '@noemata/sql/ast/ast_errors.ts';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { Table } from '@noemata/table/table.ts';
import { EMPTY_META } from '@noemata/table/value_meta.ts';
import {
  bindMockStatement,
  createMockDBEngine,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { compiledPlan } from './compiled_plan.ts';
import { EnginePlan } from './engine_plan.ts';
import { planValues } from './plan_values.ts';
import { ExecutionRegions } from './execution_regions.ts';
import { CallingThreadInMemoryEngine, type InMemoryEngine } from './in_memory_engine.ts';
import { tryInMemoryQuery as executeQuery, type InMemoryCandidate } from './in_memory_query.ts';
import type { InMemoryExecution } from './in_memory_executor.ts';
import { inMemoryPlannerObserver } from './in_memory_planner_observer.ts';
import type { DBEngine } from './db_engine.ts';
import { compiledStatementOf } from './testing/compiled_statement.ts';

const ext = Table.fromArrays({ id: [1, 2, 3], name: ['alice', 'bob', 'charlie'] });

const engine = createMockDBEngine();
const driver = { bind: bindMockStatement };
const regions = new ExecutionRegions();
const planDriver = {
  queryDialect: testDialect,
  render: testDialect.render.bind(testDialect),
  bind: bindMockStatement,
};

/** A query as the execute stage holds it: the plan of the boundary parse of `sql`, without an open statement. */
function resolved(
  sql: string,
  tables: Record<string, Table> = { ext },
  parameters: Record<string, unknown> = {},
  bound: Record<string, unknown> = {},
): InMemoryCandidate {
  const node = testDialect.parseOrRaw(q.uncached, sql, bound);
  const statement = EnginePlan.of(
    compiledPlan(planDriver, compiledStatementOf(node), { regions, target: { closed: true } }),
  );
  return {
    kind: 'panel',
    statement,
    values: planValues(statement, parameters),
    externalTables: new Map(Object.entries(tables)),
  };
}
const lifetime = new AbortController();
afterAll(() => lifetime.abort());

/** The engine that plans and runs each statement on the calling thread. */
const inlineEngine = new CallingThreadInMemoryEngine<unknown>({
  dialect: testDialect.inMemoryStatements.dialect,
  rules: { [testDialect.name]: testDialect.inMemoryTypeRules },
});

/** An engine that gives each statement to `execute` in place of the inline engine's `execute`. */
function engineWith(execute: InMemoryEngine<unknown>['execute']): InMemoryEngine<unknown> {
  return {
    execute,
    render: (statement, options) => inlineEngine.render(statement, options),
  };
}

function tryInMemoryQuery(engine: DBEngine, binder: typeof driver, candidate: InMemoryCandidate) {
  return executeQuery(engine, binder, candidate, {
    lifetime: null,
    resultSize: null,
    signal: lifetime.signal,
    engine: inlineEngine,
    regions,
  });
}

async function served(query: InMemoryCandidate): Promise<Record<string, unknown>[]> {
  const out = await tryInMemoryQuery(engine, driver, query);
  if (out === undefined) {
    throw new Error('expected the query to be served in memory');
  }
  return out.toRecords();
}

describe('tryInMemoryQuery', () => {
  it.each([
    ['SELECT unsupported(ext.id) FROM ext JOIN logs ON ext.id = logs.id', 'logs'],
    ['SELECT unsupported(ext.id) FROM ext JOIN logs_view ON ext.id = logs_view.id', 'logs_view'],
    [
      'WITH source AS (SELECT * FROM logs_view) SELECT * FROM ext JOIN source ON ext.id = source.id',
      'logs_view',
    ],
  ])('identifies database relations for refused queries: %s', async (sql, table) => {
    const previous = inMemoryPlannerObserver.current;
    const decisions: unknown[] = [];
    inMemoryPlannerObserver.current = (decision) => decisions.push(decision);
    try {
      expect(await tryInMemoryQuery(engine, driver, resolved(sql))).toBeUndefined();
      expect(decisions).toEqual([
        expect.objectContaining({
          in_memory: 'refused',
          database_tables: [table],
        }),
      ]);
    } finally {
      inMemoryPlannerObserver.current = previous;
    }
  });

  it('composes the statement in a region that it releases when the execution served, refused or threw', async () => {
    const used = new ExecutionRegions();
    const seen: { region: ASTRegion; root: ASTFragment }[] = [];
    const failure = new Error('The executor failed.');
    // An engine that records the statement it received, and then plans it as the
    // inline engine does or answers with `execution`.
    const observing = (execution: InMemoryExecution | null): InMemoryEngine<unknown> =>
      engineWith((statement, tables, options) => {
        seen.push({ region: statement.ast.regions[0]!, root: statement.ast.root });
        return execution ?? inlineEngine.execute(statement, tables, options);
      });
    const run = (sql: string, execution: InMemoryExecution | null) =>
      executeQuery(engine, driver, resolved(sql), {
        lifetime: null,
        resultSize: null,
        signal: lifetime.signal,
        engine: observing(execution),
        regions: used,
      });
    const outcomes = [
      (await run('SELECT name FROM ext LIMIT 1', null))?.toRecords(),
      await run('SELECT unsupported(id) FROM ext', null),
      await Promise.resolve()
        .then(() =>
          run('SELECT id FROM ext', { mode: 'worker', run: () => Promise.reject(failure) }),
        )
        .catch((error: unknown) => error),
    ];
    expect({
      outcomes,
      // Each execution wrote into the one region, which the one before it released.
      regions: seen.map(({ region }) => region === seen[0]!.region),
      released: seen.map(({ root }) => root.stale),
      free: used.acquire() === seen[0]!.region,
    }).toEqual({
      outcomes: [[{ name: 'alice' }], undefined, failure],
      regions: [true, true, true],
      released: [true, true, true],
      free: true,
    });
  });

  it('serves a projection with ORDER BY and LIMIT from the bound table', async () => {
    expect(await served(resolved('SELECT name FROM ext ORDER BY id DESC LIMIT 2'))).toEqual([
      { name: 'charlie' },
      { name: 'bob' },
    ]);
  });

  it('serves a table bound through an identifier placeholder, the common frame shape', async () => {
    const query = resolved(
      'SELECT name FROM {tbl:Identifier} ORDER BY id',
      { ext },
      {},
      {
        tbl: 'ext',
      },
    );
    expect((await served(query)).map((row) => row.name)).toEqual(['alice', 'bob', 'charlie']);
  });

  it('counts rows and answers SELECT *', async () => {
    expect(Number((await served(resolved('SELECT count() AS n FROM ext')))[0]!.n)).toBe(3);
    expect(await served(resolved('SELECT * FROM ext'))).toHaveLength(3);
  });

  it('binds a LIMIT and OFFSET the boundary parse left unbound from the resolved parameters', async () => {
    // The paginated-frame shape: the page size arrives from context after the
    // parse, so the tree carries the placeholder as text.
    expect(
      await served(
        resolved('SELECT name FROM ext LIMIT {pageSize:Int32}', { ext }, { pageSize: 2 }),
      ),
    ).toEqual([{ name: 'alice' }, { name: 'bob' }]);
    expect(
      await served(
        resolved(
          'SELECT name FROM ext ORDER BY id LIMIT {pageSize:Int32} OFFSET {page:Int32}',
          {
            ext,
          },
          { pageSize: 1, page: 1 },
        ),
      ),
    ).toEqual([{ name: 'bob' }]);
    expect(
      await tryInMemoryQuery(
        engine,
        driver,
        resolved('SELECT name FROM ext LIMIT {pageSize:Int32}'),
      ),
    ).toBeUndefined();
  });

  it('stamps provenance: the local statement and the input tables it read', async () => {
    const seeded = ext.withSource({ database: { query: { executed: 'origin of ext' } } });
    const out = await tryInMemoryQuery(
      engine,
      driver,
      resolved('SELECT name FROM ext ORDER BY id', { ext: seeded }),
    );
    if (out?.source === undefined || !('database' in out.source)) {
      throw new Error('expected a database source');
    }
    const { query } = out.source.database;
    expect({ text: query?.text, executed: query?.executed, json: JSON.stringify(query) }).toEqual({
      text: 'SELECT name FROM ext ORDER BY id',
      executed: 'SELECT name FROM ext ORDER BY id',
      json: '{"text":"SELECT name FROM ext ORDER BY id","executed":"SELECT name FROM ext ORDER BY id"}',
    });
    expect(out.source.database.transport).toBeUndefined();
    expect(out.source.database.inputs?.get('ext')).toEqual({
      database: { query: { executed: 'origin of ext' } },
    });
  });

  it('rebuilds statement provenance from main-thread inputs when the execution has none', async () => {
    const source = { database: { query: { executed: 'origin of ext' } } };
    const seeded = ext.withSource(source);
    // An engine whose execution reads its inputs without their metadata.
    const stripping = engineWith((statement, tables, options) => {
      const stripped = new Map(
        [...tables].map(
          ([name, table]) => [name, table.replaceMetadata(EMPTY_META, table.columnMeta)] as const,
        ),
      );
      return inlineEngine.execute(statement, stripped, options);
    });
    const candidate = resolved('SELECT name FROM ext', { ext: seeded });
    const result = await executeQuery(engine, driver, candidate, {
      lifetime: null,
      resultSize: null,
      signal: lifetime.signal,
      engine: stripping,
      regions,
    });
    const expected = await tryInMemoryQuery(engine, driver, candidate);
    expect({
      source: result?.source,
      rows: result?.toRecords(),
      inputSource: seeded.source,
    }).toEqual({
      source: expected?.source,
      rows: expected?.toRecords(),
      inputSource: source,
    });
  });

  it('plans against the table the query names among several, and refuses a sibling column', async () => {
    const orders = Table.fromArrays({ order_id: [10, 20], amount: [100, 200] });
    const tables = { ext, orders, unused: Table.fromArrays({ k: ['x'] }) };
    expect(await served(resolved('SELECT amount FROM orders ORDER BY order_id', tables))).toEqual([
      { amount: 100 },
      { amount: 200 },
    ]);
    expect(
      await tryInMemoryQuery(engine, driver, resolved('SELECT amount FROM ext', tables)),
    ).toBeUndefined();
    expect(
      await tryInMemoryQuery(
        engine,
        driver,
        resolved('SELECT * FROM ext JOIN orders ON ext.id = orders.order_id', tables),
      ),
    ).toBeUndefined();
  });

  it('leaves the rest to the database', async () => {
    const remote = [
      'SELECT * FROM ext WHERE unsupported(id) > 1',
      'SELECT * FROM other',
      'SELECT * FROM ext FINAL',
      'SELECT * FROM ext LIMIT 1 WITH TIES',
      '(SELECT name FROM ext) ORDER BY name LIMIT 1',
      'SELECT * FROM ext LIMIT 10 SETTINGS max_threads = 1',
    ];
    for (const sql of remote) {
      expect(await tryInMemoryQuery(engine, driver, resolved(sql)), sql).toBeUndefined();
    }
    const noTables = resolved('SELECT * FROM ext', {});
    expect(await tryInMemoryQuery(engine, driver, noTables)).toBeUndefined();
  });

  it('runs a statement in the database when an input is not inline', async () => {
    const previous = inMemoryPlannerObserver.current;
    const decisions: unknown[] = [];
    inMemoryPlannerObserver.current = (decision) => decisions.push(decision);
    try {
      const candidate = resolved('SELECT id FROM ext UNION ALL SELECT id FROM db_rows');
      const out = await tryInMemoryQuery(engine, driver, candidate);
      expect({ out, decisions }).toEqual({
        out: undefined,
        decisions: [
          {
            in_memory: 'refused',
            reason: 'table "db_rows" is not an external in-memory table',
            sql: candidate.statement.text().sql,
            database_tables: ['db_rows'],
          },
        ],
      });
    } finally {
      inMemoryPlannerObserver.current = previous;
    }
  });

  it('refuses a statement that reads a table without an inline input before the engine receives it', async () => {
    let received = 0;
    const counting = engineWith((statement, tables, options) => {
      received++;
      return inlineEngine.execute(statement, tables, options);
    });
    const run = (sql: string) =>
      executeQuery(engine, driver, resolved(sql), {
        lifetime: null,
        resultSize: null,
        signal: lifetime.signal,
        engine: counting,
        regions,
      });
    expect({
      database: await run('SELECT id FROM ext UNION ALL SELECT id FROM db_rows'),
      afterDatabase: received,
      inline: (await run('SELECT id FROM ext LIMIT 1'))?.toRecords(),
      afterInline: received,
    }).toEqual({ database: undefined, afterDatabase: 0, inline: [{ id: 1 }], afterInline: 1 });
  });

  it('composes the statement against the interning table of the compile, so it references the fragments that the table keeps', async () => {
    using store = q.table();
    const b = store.cached;
    const node = b.select({
      items: [b.selectItem(b.ident('name'))],
      from: b.ident('ext'),
      // An interned expression without a slot, whose fragment the table of the store keeps.
      where: b.case({
        branches: [
          { when: b.binary(b.ident('id'), { greater_than: {} }, b.number(2)), then: b.bool(true) },
          { when: b.binary(b.ident('id'), { less_than: {} }, b.number(2)), then: b.bool(false) },
        ],
        else: b.binary(b.ident('name'), { equal: {} }, b.string('bob')),
      }),
    });
    const owners: string[][] = [];
    const recording = engineWith((statement, tables, options) => {
      owners.push(
        statement.ast.regions.map((region) =>
          region === store.astRegion
            ? 'store'
            : region === q.process.astRegion
              ? 'process'
              : 'statement',
        ),
      );
      return inlineEngine.execute(statement, tables, options);
    });
    const run = async () =>
      (
        await executeQuery(
          engine,
          driver,
          {
            kind: 'panel',
            statement: EnginePlan.of(
              compiledPlan(planDriver, compiledStatementOf(node, {}, store), {
                regions,
                target: { closed: true },
              }),
            ),
            values: [],
            externalTables: new Map([['ext', ext]]),
          },
          { lifetime: null, resultSize: null, signal: lifetime.signal, engine: recording, regions },
        )
      )?.toRecords();
    // The statement also lists the region of the process table once that table keeps a fragment.
    expect({
      rows: await run(),
      owners: owners.map((regions) => regions.filter((owner) => owner !== 'process')),
    }).toEqual({
      rows: [{ name: 'bob' }, { name: 'charlie' }],
      owners: [['statement', 'store']],
    });
  });

  it('composes again when the store table of a plan with a lifetime was disposed before the execution', async () => {
    const store = q.table();
    const b = store.cached;
    const node = b.select({
      items: [b.selectItem(b.ident('name'))],
      from: b.ident('ext'),
      where: b.binary(b.ident('id'), { greater_than: {} }, b.number(1)),
    });
    using planLifetime = new DisposableStack();
    const statement = EnginePlan.of(
      compiledPlan(planDriver, compiledStatementOf(node, {}, store), {
        regions,
        target: { lifetime: planLifetime },
      }),
    );
    store[Symbol.dispose]();
    const rows = (
      await tryInMemoryQuery(engine, driver, {
        kind: 'panel',
        statement,
        values: statement.values,
        externalTables: new Map([['ext', ext]]),
      })
    )?.toRecords();
    expect({ rows, sql: statement.text().sql }).toEqual({
      rows: [{ name: 'bob' }, { name: 'charlie' }],
      sql: 'SELECT name FROM ext WHERE id > 1',
    });
  });

  describe('the in-memory span', () => {
    let exporter: InMemorySpanExporter;

    beforeEach(() => {
      trace.disable();
      otelContext.disable();
      const contextManager = new AsyncLocalStorageContextManager();
      contextManager.enable();
      otelContext.setGlobalContextManager(contextManager);
      exporter = new InMemorySpanExporter();
      trace.setGlobalTracerProvider(
        new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
      );
    });

    afterEach(() => {
      trace.disable();
      otelContext.disable();
    });

    it('records the outcome, and the statement of a query it served', async () => {
      await tryInMemoryQuery(engine, driver, resolved('SELECT name FROM ext LIMIT 1'));
      await tryInMemoryQuery(
        engine,
        driver,
        resolved('SELECT name FROM ext WHERE unsupported(id) = 1'),
      );
      const spans = exporter.getFinishedSpans().filter((s) => s.name === 'noemata.in_memory_query');
      expect(
        spans.map((s) => [
          s.attributes[ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME],
          s.attributes[ATTR_NOEMATA_DB_PLAN],
          s.attributes[ATTR_NOEMATA_WORKER_MODE],
          s.attributes[ATTR_NOEMATA_DB_CACHE],
          s.attributes[ATTR_DB_QUERY_TEXT],
          s.attributes[ATTR_NOEMATA_DB_IN_MEMORY_SKIP_REASON],
          s.attributes[ATTR_NOEMATA_DB_IN_MEMORY_REFUSAL_REASON],
        ]),
      ).toEqual([
        [
          'accepted',
          'in_memory',
          'inline',
          'memory',
          'SELECT name FROM ext LIMIT 1',
          undefined,
          undefined,
        ],
        ['refused', 'unsupported', undefined, undefined, undefined, 'where_expression', undefined],
      ]);
    });
  });

  describe('a statement that the engine cannot read', () => {
    let exporter: InMemorySpanExporter;

    beforeEach(() => {
      trace.disable();
      exporter = new InMemorySpanExporter();
      trace.setGlobalTracerProvider(
        new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
      );
    });

    afterEach(() => {
      trace.disable();
    });

    it('is thrown without an accepted outcome, a plan count, an observer call or a bound statement', async () => {
      const failure = new Error('The executor failed.');
      const bind = vi.fn(bindMockStatement);
      const decisions: string[] = [];
      const previous = inMemoryPlannerObserver.current;
      inMemoryPlannerObserver.current = (decision) => decisions.push(decision.in_memory);
      const run = (execute: InMemoryEngine<unknown>['execute']) =>
        Promise.resolve()
          .then(() =>
            executeQuery(engine, { bind }, resolved('SELECT name FROM ext LIMIT 1'), {
              lifetime: null,
              resultSize: null,
              signal: lifetime.signal,
              engine: engineWith(execute),
              regions,
            }),
          )
          .then(
            () => 'served',
            (error: unknown) =>
              ASTStaleFragmentError.is(error) ? 'stale' : error === failure ? 'failure' : error,
          );
      try {
        const thrown = [
          // The calling thread plans in `run`, after the region of the statement was written again.
          await run((statement, tables, options) => {
            const execution = inlineEngine.execute(statement, tables, options);
            return {
              mode: execution.mode,
              run: () => {
                statement.ast.regions[0]!.reset();
                return execution.run();
              },
            };
          }),
          // A worker answers its task with the error, which the calling thread throws.
          await run(() => ({
            mode: 'worker',
            run: () => Promise.reject(new ASTStaleFragmentError(7)),
          })),
          // An error of the executor follows an accepted plan.
          await run(() => ({ mode: 'worker', run: () => Promise.reject(failure) })),
        ];
        const spans = exporter
          .getFinishedSpans()
          .filter((span) => span.name === 'noemata.in_memory_query');
        expect({
          thrown,
          spans: spans.map((span) => [
            span.attributes[ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME],
            span.attributes[ATTR_NOEMATA_DB_PLAN],
            span.attributes[ATTR_DB_QUERY_TEXT],
          ]),
          decisions,
          bound: bind.mock.calls.length,
        }).toEqual({
          thrown: ['stale', 'stale', 'failure'],
          spans: [
            [undefined, undefined, undefined],
            [undefined, undefined, undefined],
            ['accepted', 'in_memory', 'SELECT name FROM ext LIMIT 1'],
          ],
          decisions: ['accepted'],
          bound: 1,
        });
      } finally {
        inMemoryPlannerObserver.current = previous;
      }
    });
  });

  describe('the query plan metrics', () => {
    let exporter: InMemoryMetricExporter;
    let provider: MeterProvider;

    beforeEach(() => {
      // Another test file in this worker may have registered a global provider,
      // which would make ours a no-op; and earlier tests here recorded against
      // the no-op meter, whose instruments the façade caches.
      metrics.disable();
      resetMeterCache();
      exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
      provider = new MeterProvider({
        readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 })],
      });
      metrics.setGlobalMeterProvider(provider);
    });

    afterEach(async () => {
      await provider.shutdown();
      metrics.disable();
      resetMeterCache();
    });

    async function points(name: string) {
      await provider.forceFlush();
      // Cumulative: each flush exports the running totals again.
      return (exporter.getMetrics().at(-1)?.scopeMetrics ?? [])
        .flatMap((sm) => sm.metrics)
        .filter((metric) => metric.descriptor.name === name)
        .flatMap((metric) =>
          metric.dataPoints.map((point) => ({
            plan: point.attributes[ATTR_NOEMATA_DB_PLAN],
            kind: point.attributes['noemata.db.query_kind'],
            mode: point.attributes[ATTR_NOEMATA_WORKER_MODE],
            count: typeof point.value === 'number' ? point.value : point.value.count,
          })),
        )
        .sort((a, b) => String(a.plan).localeCompare(String(b.plan)));
    }

    it('counts where each statement ran, telling a database table from a coverage gap', async () => {
      await tryInMemoryQuery(engine, driver, resolved('SELECT name FROM ext LIMIT 1'));
      // Reads only the inline table, but the planner cannot evaluate the call.
      await tryInMemoryQuery(
        engine,
        driver,
        resolved('SELECT * FROM ext WHERE unsupported(id) > 1'),
      );
      // Reads a table that is not inline, so the database is the only place it can run.
      await tryInMemoryQuery(engine, driver, resolved('SELECT * FROM other'));
      // No inline tables at all: never planned, and no span.
      await tryInMemoryQuery(engine, driver, resolved('SELECT * FROM ext', {}));

      expect(await points(METRIC_DB_QUERY_PLAN_COUNT)).toEqual([
        { plan: 'database', kind: 'panel', mode: undefined, count: 2 },
        { plan: 'in_memory', kind: 'panel', mode: undefined, count: 1 },
        { plan: 'unsupported', kind: 'panel', mode: undefined, count: 1 },
      ]);
      expect(await points(METRIC_DB_IN_MEMORY_DURATION)).toEqual([
        { plan: undefined, kind: 'panel', mode: 'inline', count: 1 },
      ]);
    });
  });
});

it('serves WHERE with a bound parameter and records the accepted path', async () => {
  expect(
    await served(
      resolved('SELECT name FROM ext WHERE id > {minimum:Int32}', { ext }, { minimum: 1 }),
    ),
  ).toEqual([{ name: 'bob' }, { name: 'charlie' }]);
  expect(
    await tryInMemoryQuery(
      engine,
      driver,
      resolved('SELECT name FROM ext WHERE id > {minimum:Int32}'),
    ),
  ).toBeUndefined();
});

it('the NOEMATA_DISABLE_IN_MEMORY_PLANNER env var forces every query to the engine', async () => {
  // The parity harness sets this to run the workflow suite with the
  // planner off, so a mismatch between what the compilers emit and what
  // ClickHouse computes surfaces as a workflow-test failure.
  const previous = process.env.NOEMATA_DISABLE_IN_MEMORY_PLANNER;
  process.env.NOEMATA_DISABLE_IN_MEMORY_PLANNER = '1';
  try {
    expect(
      await tryInMemoryQuery(engine, driver, resolved('SELECT name FROM ext ORDER BY id')),
    ).toBeUndefined();
  } finally {
    if (previous === undefined) {
      delete process.env.NOEMATA_DISABLE_IN_MEMORY_PLANNER;
    } else {
      process.env.NOEMATA_DISABLE_IN_MEMORY_PLANNER = previous;
    }
  }
});

/** The counts of `counts` that are not zero, with the source splits flattened. */
function nonZero(counts: EngineCounts): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const visit = (value: unknown, path: string) => {
    if (typeof value === 'number') {
      if (value !== 0) {
        out[path] = value;
      }
    } else if (Array.isArray(value)) {
      if (value.length > 0) {
        out[path] = value;
      }
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        visit(entry, path === '' ? key : `${path}.${key}`);
      }
    }
  };
  visit(counts, '');
  return out;
}

it('counts the work of in-memory executions by the source of their compile', async () => {
  const accounting = new NodeCounts();
  accounting.engine.retainPlans = true;
  enableNodeAccounting(accounting);
  try {
    const kept = testDialect.parseOrRaw(
      q.uncached,
      'SELECT name FROM ext WHERE id > {minimum:Int32}',
      {},
    );
    const built = testDialect.parseOrRaw(q.uncached, 'SELECT id FROM ext ORDER BY id', {});
    // `ViewCompiler.compileStatement` records the source of each compile it returns.
    const execute = async (
      node: QueryNode,
      source: Exclude<StatementSource, 'unrecorded'>,
      minimum: number,
    ) => {
      const compiled = compiledStatementOf(node);
      accounting.engine.recordCompile(compiled, source);
      const statement = EnginePlan.of(
        compiledPlan(planDriver, compiled, { regions, target: { closed: true } }),
      );
      const table = await tryInMemoryQuery(engine, driver, {
        kind: 'workflow',
        statement,
        values: planValues(statement, { minimum }),
        externalTables: new Map([['ext', ext]]),
      });
      return table?.numRows;
    };
    const rows = [
      await execute(kept, 'prepared', 1),
      await execute(kept, 'prepared', 2),
      await execute(kept, 'prepared', 300),
      await execute(built, 'node', 0),
    ];
    expect(accounting.engine.retainedPlans()).toEqual({
      plans: 2,
      usingKeptPrograms: 0,
      holdingRegions: 0,
    });
    expect({ rows, counts: nonZero(accounting.engine.take()) }).toMatchInlineSnapshot(`
      {
        "counts": {
          "compiles.node": 1,
          "compiles.prepared": 3,
          "compositions.again.node": 1,
          "compositions.again.prepared": 3,
          "compositions.first.node": 1,
          "compositions.first.prepared": 3,
          "plannings.bySource.node": 1,
          "plannings.bySource.prepared": 3,
          "plannings.differences.none": 1,
          "plannings.differences.valueTypes": 1,
          "plannings.distinctKeys": 2,
          "plannings.engines": 1,
          "plannings.repeatedKey": 2,
          "plannings.total": 4,
          "routes.accepted.node": 1,
          "routes.accepted.prepared": 3,
          "routes.executed.node": 1,
          "routes.executed.prepared": 3,
          "runBuilt": [
            {
              "executions": 1,
              "source": "node",
              "sql": "SELECT id FROM ext ORDER BY id",
            },
          ],
        },
        "rows": [
          2,
          1,
          0,
          3,
        ],
      }
    `);
  } finally {
    disableNodeAccounting();
  }
});
