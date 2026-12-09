import { firstValueFrom } from 'rxjs';
import { int32 } from '@uwdata/flechette';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { metrics, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import {
  METRIC_DB_CACHE_BYTES,
  METRIC_DB_CACHE_ENTRIES,
  resetMeterCache,
  setStatementPolicy,
} from '@noemata/telemetry';
import { ATTR_NOEMATA_DB_PLAN_ID } from '@noemata/telemetry/semconv';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
  type InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { q, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { Table } from '@noemata/table/table.ts';
import { testReadsColumn } from '../testing/column_key.ts';
import { buildView, tableBinding } from '../testing/view_fixtures.ts';
import { TEST_COMPILER_DRIVER, unroutedInstance } from '../testing/compile_view.ts';
import { type ParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { emptyViewInstance } from '../view/model/view_instance_node.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import type { DBResourceDriver } from './resources/resource_driver.ts';
import { planSQL } from './engine_plan.ts';
import { holeValuesByName } from './plan_values.ts';
import { createDBEngine } from './create_db_engine.ts';
import { InstanceStatement, type InstanceStatementEngine } from './instance_statement.ts';
import { nextReportTime, PLAN_DEMAND_MAX_LENGTH } from './plan_demand_reporter.ts';
import { CallingThreadInMemoryEngine } from './in_memory_engine.ts';
import { createInlineExecutor } from './in_memory_executor.ts';
import type { DBDriver, DBSendOptions } from './db_driver.ts';
import type { DBEngine } from './db_engine.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

// Above `warn`: the failed-lookup case below logs one, and a passing run stays quiet.
const logger = new ServerLoggerProvider({ level: 'error' }).get();
const signal = new AbortController().signal;

/** A discovery that answers `answer()` for every table it is asked for. */
function each(
  answer: () => InstalledResources | undefined,
): (tables: readonly string[]) => Promise<Array<InstalledResources | undefined>> {
  return async (tables) => tables.map(answer);
}

/** Test driver with configurable query and resource discovery. */
function driverWith(
  overrides: {
    send?: DBDriver['send'];
    discover?: DBResourceDriver['discover'];
  } = {},
) {
  const send = vi.fn(async (_statement: unknown, _options: DBSendOptions) => []);
  const driver: DBDriver = {
    ...TEST_COMPILER_DRIVER,
    viewDialect: TEST_VIEW_DIALECT,
    dialect: 'clickhouse',
    measurementSettings: {},
    resolveQueryOptions(options) {
      const settings = options.settings?.[testDialect.name] ?? {};
      return {
        settings,
        inMemoryDialect:
          options.timeout !== undefined || options.allColumns
            ? undefined
            : testDialect.withQuerySettings(settings),
      };
    },
    namespace: undefined,
    deployment: 'noemata_wt_scratch',
    clusterName: () => 'default',
    render: (node, options) => testDialect.render(node, options),
    bind: (statement) => {
      const executable = toFragmentObject(statement);
      return { executable, readable: executable.sql };
    },
    send: overrides.send ?? (send as unknown as DBDriver['send']),
    resultSummary: () => undefined,
    resources: {
      discover: overrides.discover ?? each(() => NO_INSTALLED_RESOURCES),
      supports: () => ({ ok: false, reason: 'test driver' }),
      projectionItem: () => ({ refused: 'test driver' }),
      columnType: () => ({ ok: false, reason: 'test driver' }),
      columnCodec: () => ({ ok: false, reason: 'test driver' }),
      indexType: () => ({ ok: false, reason: 'test driver' }),
      columnKey: () => null,
      readsColumn: testReadsColumn,
      rollupOffer: () => {
        throw new Error('The test driver builds no rollup offer.');
      },
      rollupRawRows: () => {
        throw new Error('The test driver reads no rollup rows.');
      },
      rollupInlinePlanner: () => {
        throw new Error('The test driver plans no inline aggregate.');
      },
      installedRollups: () => [],
      installedColumn: () => null,
    },
    lookups: {
      tableColumns: async () => new Map<string, ReadonlySet<string>>(),
      cumulativeSamples: () => [],
      cumulativeCheck: (statement) => statement,
      describe: (statement) => statement,
      text: (column) => column,
      matches: (text, value) => q.uncached.binary(text, { equal: {} }, value),
      isTableNotFound: () => false,
      completion: () => ({
        classify: () => {
          throw new Error('The fake driver completes nothing.');
        },
        complete: async () => {
          throw new Error('The fake driver completes nothing.');
        },
      }),
    },
  };
  return { driver, send };
}

/** A rollup of `otel_logs` whose backfill has `ready` state. */
function rollup(ready: boolean): InstalledRollup {
  return {
    table: 'noemata_rollup_logs_by_service__01234567',
    name: 'noemata_rollup_logs_by_service',
    hash: '01234567',
    nullableColumns: new Set<string>(),
    grainMs: 60_000,
    dimensions: [],
    measures: new Set<string>(),
    from: null,
    ready,
    retired: false,
    covered: null,
    retentionMs: null,
    definition: {
      timestamp: q.uncached.ident('Timestamp'),
      dimensions: [],
      where: [],
      states: [],
    },
    owner: {
      declaration: '@frames/acceleration/logs.resources.json#by_service',
      frame_id: 'acceleration',
    },
  };
}

/**
 * View over `table` with a derived scalar that reads `Body`. The fixture marks
 * `Body` as text-indexed.
 */
const viewOver = (alias: string, table = 'otel_logs') =>
  buildView({
    tables: {
      [alias]: tableBinding({
        table,
        derivedScalars: {
          Starts: "countIf(Body = 'x' AND ServiceName = 'web')",
          Errors: "countIf(SeverityText = 'ERROR')",
        },
      }),
    },
  });

/** The instance of `view`, unrouted, once `engine` has discovered the resources of its tables. */
function discoveredInstance(
  engine: DBEngine,
  view: ParameterizedViewNode,
): Promise<ViewInstanceNode> {
  return engine.discover(unroutedInstance(view));
}

/**
 * The scan a plan over `view` narrows to, as `WHERE …)` text, or `undefined`
 * when it stays wide.
 */
function scanOf(engine: DBEngine, view: ViewInstanceNode, alias: string): string | undefined {
  const plan = engine.plan(
    engine.compileStatement(
      view,
      q.uncached.syntax.statement(`SELECT Starts, Errors FROM ${alias}`),
    ),
    { closed: true },
  );
  return planSQL(plan).match(/WHERE [^)]*\)/)?.[0];
}

describe('createDBEngine', () => {
  it('batches equivalent SQL and structured source scans with their physical table', async () => {
    const discover = vi.fn(each(() => NO_INSTALLED_RESOURCES));
    const { driver, send } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });
    await discoveredInstance(
      engine,
      buildView({
        tables: {
          direct: tableBinding({ table: 'samples' }),
          structured: tableBinding({
            table: 'samples',
            relation: { query: { from: 'samples', select: ['Value'] } },
          }),
          text: tableBinding({ table: 'text', relation: { query: 'SELECT Value FROM samples' } }),
        },
      }),
    );
    expect(discover.mock.calls.map(([tables]) => tables)).toEqual([['samples']]);
    expect(send).not.toHaveBeenCalled();
  });

  it("discovers a physical table's resources once and uses them for each view", async () => {
    const discover = vi.fn(
      each(() => ({
        ...NO_INSTALLED_RESOURCES,
        unnarrowable: new Set(['Body']),
      })),
    );
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });

    const [logs, events] = await Promise.all([
      discoveredInstance(engine, viewOver('logs')),
      discoveredInstance(engine, viewOver('events')),
    ]);
    const again = await discoveredInstance(engine, viewOver('again'));

    expect(discover).toHaveBeenCalledTimes(1);
    const narrowed = "WHERE ServiceName = 'web' OR SeverityText = 'ERROR')";
    expect([
      scanOf(engine, logs, 'logs'),
      scanOf(engine, events, 'events'),
      scanOf(engine, again, 'again'),
    ]).toEqual([narrowed, narrowed, narrowed]);
  });

  it('binds `_deployment_name` to the driver deployment in every plan', async () => {
    const { driver } = driverWith();
    const engine = createDBEngine(driver, { logger });
    const logs = await discoveredInstance(engine, viewOver('logs'));

    const plan = engine.plan(
      engine.compileStatement(
        logs,
        q.uncached.syntax.statement('SELECT _deployment_name AS Deployment FROM logs'),
      ),
      { closed: true },
    );
    expect({
      key: /\{qp\d+:String\} AS _deployment_name/.test(planSQL(plan)),
      bound: holeValuesByName(plan.holes, plan.values)['_deployment_name'],
    }).toEqual({ key: true, bound: 'noemata_wt_scratch' });
  });

  it('keeps one metadata object for a view instance and its driver', async () => {
    const engine = createDBEngine(driverWith().driver, { logger });
    const logs = await discoveredInstance(engine, viewOver('logs'));
    const events = await discoveredInstance(engine, viewOver('events'));
    const first = engine.metadata(logs);
    const other = createDBEngine(driverWith().driver, { logger });

    expect({
      again: engine.metadata(logs) === first,
      anotherInstance: engine.metadata(events) === first,
      // The instance keeps the facts of one driver, so another engine replaces them.
      anotherEngine: other.metadata(logs) === first,
      afterAnotherEngine: engine.metadata(logs) === first,
    }).toEqual({
      again: true,
      anotherInstance: false,
      anotherEngine: false,
      afterAnotherEngine: false,
    });
  });

  it("discovers a view's tables in one call", async () => {
    const discover = vi.fn(each(() => NO_INSTALLED_RESOURCES));
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });
    await discoveredInstance(
      engine,
      buildView({
        tables: {
          logs: tableBinding({ table: 'otel_logs' }),
          spans: tableBinding({ table: 'otel_traces' }),
          more: tableBinding({ table: 'otel_logs' }),
        },
      }),
    );
    expect(discover.mock.calls.map(([tables]) => tables)).toEqual([['otel_logs', 'otel_traces']]);
  });

  it('discovers the resources again at a new revision, and a view bound before it compiles with them', async () => {
    let unnarrowable = new Set(['Body']);
    const discover = vi.fn(each(() => ({ ...NO_INSTALLED_RESOURCES, unnarrowable })));
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });

    const logs = await discoveredInstance(engine, viewOver('logs'));
    engine.setRevision('r1');
    const before = scanOf(engine, logs, 'logs');
    unnarrowable = new Set();
    engine.setRevision('r2');
    await discoveredInstance(engine, viewOver('logs'));

    expect(discover).toHaveBeenCalledTimes(2);
    expect({ before, after: scanOf(engine, logs, 'logs') }).toEqual({
      before: "WHERE ServiceName = 'web' OR SeverityText = 'ERROR')",
      after: "WHERE Body = 'x' AND ServiceName = 'web' OR SeverityText = 'ERROR')",
    });
  });

  it('discovers a table again once a rollup it holds that is not ready has been answered for 30 seconds', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const discover = vi.fn(each(() => ({ ...NO_INSTALLED_RESOURCES, rollups: [rollup(false)] })));
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });
    const logs = await discoveredInstance(engine, viewOver('logs'));
    scanOf(engine, logs, 'logs');
    vi.setSystemTime(29_999);
    scanOf(engine, logs, 'logs');
    const early = discover.mock.calls.length;
    vi.setSystemTime(30_000);
    scanOf(engine, logs, 'logs');
    await Promise.resolve();
    expect({ early, late: discover.mock.calls.length }).toEqual({ early: 1, late: 2 });
  });

  it('discovers again only the table whose rollup is not ready, and compiles with the new discovery once the rollup is ready', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // The first read of `otel_logs` holds a rollup that is not ready and a text-indexed `Body`; the
    // second read holds the ready rollup and no text index.
    let logsReads = 0;
    const discover = vi.fn(async (tables: readonly string[]) =>
      tables.map((table): InstalledResources => {
        if (table !== 'otel_logs') {
          return { ...NO_INSTALLED_RESOURCES, unnarrowable: new Set(['Body']) };
        }
        logsReads += 1;
        return logsReads === 1
          ? { ...NO_INSTALLED_RESOURCES, rollups: [rollup(false)], unnarrowable: new Set(['Body']) }
          : { ...NO_INSTALLED_RESOURCES, rollups: [rollup(true)] };
      }),
    );
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });
    const derivedScalars = {
      Starts: "countIf(Body = 'x' AND ServiceName = 'web')",
      Errors: "countIf(SeverityText = 'ERROR')",
    };
    const view = buildView({
      tables: {
        logs: tableBinding({ table: 'otel_logs', derivedScalars }),
        spans: tableBinding({ table: 'otel_traces', derivedScalars }),
      },
    });
    const instance = await discoveredInstance(engine, view);
    const before = [scanOf(engine, instance, 'logs'), scanOf(engine, instance, 'spans')];
    vi.setSystemTime(30_000);
    // The expired discovery answers these plans and is read again behind them.
    const expired = [scanOf(engine, instance, 'logs'), scanOf(engine, instance, 'spans')];
    await new Promise((resolve) => setImmediate(resolve));
    const after = [scanOf(engine, instance, 'logs'), scanOf(engine, instance, 'spans')];
    vi.setSystemTime(120_000);
    scanOf(engine, instance, 'logs');
    await new Promise((resolve) => setImmediate(resolve));

    const indexed = "WHERE ServiceName = 'web' OR SeverityText = 'ERROR')";
    const wide = "WHERE Body = 'x' AND ServiceName = 'web' OR SeverityText = 'ERROR')";
    expect({
      discovered: discover.mock.calls.map(([tables]) => tables),
      before,
      expired,
      after,
    }).toEqual({
      // The ready rollup has no maximum age, so the later plan reads nothing again.
      discovered: [['otel_logs', 'otel_traces'], ['otel_logs']],
      before: [indexed, indexed],
      expired: [indexed, indexed],
      after: [wide, indexed],
    });
  });

  it('retries a timed-out table discovery after its delay and compiles with the result once it succeeds', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const discover = vi
      .fn(each(() => ({ ...NO_INSTALLED_RESOURCES, unnarrowable: new Set(['Body']) })))
      .mockRejectedValueOnce(new Error('Timeout exceeded: elapsed 2000 ms'));
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });

    const logs = await discoveredInstance(engine, viewOver('logs'));
    const failed = scanOf(engine, logs, 'logs');
    await discoveredInstance(engine, viewOver('logs'));
    vi.setSystemTime(4_999);
    scanOf(engine, logs, 'logs');
    const early = discover.mock.calls.length;
    vi.setSystemTime(5_000);
    // The failed lookup answers this plan and is retried behind it.
    const retrying = scanOf(engine, logs, 'logs');
    await new Promise((resolve) => setImmediate(resolve));

    const wide = "WHERE Body = 'x' AND ServiceName = 'web' OR SeverityText = 'ERROR')";
    expect({
      failed,
      early,
      retrying,
      after: scanOf(engine, logs, 'logs'),
      late: discover.mock.calls.length,
    }).toEqual({
      failed: wide,
      early: 1,
      retrying: wide,
      after: "WHERE ServiceName = 'web' OR SeverityText = 'ERROR')",
      late: 2,
    });
  });

  it('doubles the retry delay for consecutive discovery failures up to 5 minutes', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const discoveredAt: number[] = [];
    const discover = vi.fn(async () => {
      discoveredAt.push(Date.now());
      throw new Error('Timeout exceeded: elapsed 2000 ms');
    });
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });

    const logs = await discoveredInstance(engine, viewOver('logs'));
    const scans = new Set<string | undefined>();
    for (let nowMs = 0; nowMs <= 1_000_000; nowMs += 5_000) {
      vi.setSystemTime(nowMs);
      scans.add(scanOf(engine, logs, 'logs'));
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect({ discoveredAt, scans: [...scans] }).toEqual({
      discoveredAt: [0, 5_000, 15_000, 35_000, 75_000, 155_000, 315_000, 615_000, 915_000],
      scans: ["WHERE Body = 'x' AND ServiceName = 'web' OR SeverityText = 'ERROR')"],
    });
  });

  it('reads a successful discovery once per revision regardless of elapsed time', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const discover = vi.fn(
      each(() => ({ ...NO_INSTALLED_RESOURCES, unnarrowable: new Set(['Body']) })),
    );
    const { driver } = driverWith({ discover });
    const engine = createDBEngine(driver, { logger });

    const logs = await discoveredInstance(engine, viewOver('logs'));
    const before = scanOf(engine, logs, 'logs');
    vi.setSystemTime(1_000_000);
    const after = scanOf(engine, logs, 'logs');
    await new Promise((resolve) => setImmediate(resolve));

    expect({ before, after, discovered: discover.mock.calls.length }).toEqual({
      before: "WHERE ServiceName = 'web' OR SeverityText = 'ERROR')",
      after: "WHERE ServiceName = 'web' OR SeverityText = 'ERROR')",
      discovered: 1,
    });
  });

  it('narrows as if no index covered a table whose resources the driver could not discover', async () => {
    const { driver } = driverWith({ discover: each(() => undefined) });
    const engine = createDBEngine(driver, { logger });
    const logs = await discoveredInstance(engine, viewOver('logs'));
    expect(scanOf(engine, logs, 'logs')).toBe(
      "WHERE Body = 'x' AND ServiceName = 'web' OR SeverityText = 'ERROR')",
    );
  });

  it('shares one send across identical concurrent statements, with the settings of its dialect', async () => {
    const { driver, send } = driverWith();
    const engine = createDBEngine(driver, { logger });

    await Promise.all([
      engine.query('SELECT 1', { kind: 'panel', signal, settings: { clickhouse: { a: 1 } } }),
      engine.query('SELECT 1', { kind: 'schema', signal, settings: { clickhouse: { a: 1 } } }),
    ]);
    await engine.query('SELECT 1', { kind: 'panel', signal, settings: { clickhouse: { a: 2 } } });

    expect(send).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls.map(([, options]) => [options.format, options.work.kind, options.settings]),
    ).toEqual([
      ['json', 'panel', { a: 1 }],
      ['json', 'panel', { a: 2 }],
    ]);
  });

  it('replays a completed panel statement and sends a completed workflow statement again', async () => {
    const { driver, send } = driverWith();
    const engine = createDBEngine(driver, { logger });

    await engine.query('SELECT 1', { kind: 'panel', signal });
    await engine.query('SELECT 1', { kind: 'panel', signal });
    await engine.query('SELECT 2', { kind: 'workflow', signal });
    await engine.query('SELECT 2', { kind: 'workflow', signal });
    // No workflow result was retained, so the panel has nothing to replay.
    await engine.query('SELECT 2', { kind: 'panel', signal });

    expect(send.mock.calls.map(([, options]) => [options.text, options.work.kind])).toEqual([
      ['SELECT 1', 'panel'],
      ['SELECT 2', 'workflow'],
      ['SELECT 2', 'workflow'],
      ['SELECT 2', 'panel'],
    ]);
  });

  it('disposes the calling-thread engine that it created, and not the engine of a runtime it was given', () => {
    const disposals = vi.spyOn(CallingThreadInMemoryEngine.prototype, Symbol.dispose);
    onTestFinished(() => disposals.mockRestore());
    const { driver } = driverWith();
    const given = new CallingThreadInMemoryEngine({
      dialect: driver.queryDialect.inMemoryStatements.dialect,
      rules: { [driver.dialect]: driver.queryDialect.inMemoryTypeRules },
    });
    createDBEngine(driver, {
      logger,
      inMemory: { executor: createInlineExecutor(), engine: given },
    })[Symbol.dispose]();
    const withRuntime = disposals.mock.contexts.length;
    createDBEngine(driver, { logger })[Symbol.dispose]();
    expect({
      withRuntime,
      own: disposals.mock.contexts.length,
      given: disposals.mock.contexts.includes(given),
    }).toEqual({ withRuntime: 0, own: 1, given: false });
  });

  it('plans a statement on the empty route with the SQL as written', async () => {
    const { driver } = driverWith();
    const engine = createDBEngine(driver, { logger });
    expect(
      planSQL(
        engine.plan(
          engine.compileStatement(
            await engine.discover(EMPTY_VIEW),
            q.uncached.syntax.statement('SELECT 1 AS n FROM samples'),
          ),
          { closed: true },
        ),
      ),
    ).toBe('SELECT 1 AS n FROM samples');
  });

  it('compiles the statement a page keeps across renders to one SQL text for each window', async () => {
    const { driver } = driverWith();
    const engine = createDBEngine(driver, { logger });
    const view = await discoveredInstance(
      engine,
      buildView({
        tables: {
          logs: tableBinding({
            table: 'otel_logs',
            timestamp: 'Timestamp',
            scalars: { Errors: 'count()' },
          }),
        },
      }),
    );
    const query = q.uncached.syntax.statement('SELECT Errors FROM logs');
    const first = engine.plan(
      engine.compileStatement(view, query, { timerange: { start: 0, end: 60_000 } }),
      { closed: true },
    );
    const again = engine.plan(
      engine.compileStatement(view, query, { timerange: { start: 0, end: 60_000 } }),
      { closed: true },
    );
    // The later plan binds the next window's start value.
    const later = engine.plan(
      engine.compileStatement(view, query, {
        timerange: { start: 60_000, end: 120_000 },
      }),
      { closed: true },
    );
    expect({
      sql: planSQL(again) === planSQL(first) && planSQL(later) === planSQL(first),
      // The window values are values of the plan: they change its key and not its statement.
      statement:
        again.statementKey === first.statementKey && later.statementKey === first.statementKey,
      key: [again.key === first.key, later.key === first.key],
      text: { holes: later.holes, id: later.id },
      windows: [first, later].map(
        (plan) => holeValuesByName(plan.holes, plan.values)['_window_start'],
      ),
    }).toEqual({
      // Each compile renders the same SQL text.
      sql: true,
      statement: true,
      key: [true, false],
      text: { holes: first.holes, id: first.id },
      windows: [0, 60_000],
    });
  });
});

describe('the statement span', () => {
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
    setStatementPolicy();
  });

  // `@noemata/views/db_statements` selects database spans with `db.query.text` or `noemata.db.format`.
  it('keeps the attributes that identify a statement under the statement capture mode `none`', async () => {
    setStatementPolicy({ mode: 'none' });
    const engine = createDBEngine(driverWith().driver, { logger });
    onTestFinished(() => engine[Symbol.dispose]());

    await engine.query('SELECT 1', { kind: 'panel', signal });

    expect(
      exporter.getFinishedSpans().map(({ attributes }) => ({
        system: attributes['db.system.name'],
        format: attributes['noemata.db.format'],
        text: attributes['db.query.text'],
      })),
    ).toEqual([{ system: 'clickhouse', format: 'json', text: undefined }]);
  });
});

describe('plan identity', () => {
  it('keeps one plan ID for a nested level whose window differs from the root, at every window', async () => {
    const { driver } = driverWith();
    const engine = createDBEngine(driver, { logger });
    const view = await discoveredInstance(
      engine,
      buildView({
        tables: {
          logs: tableBinding({
            table: 'otel_logs',
            timestamp: 'Timestamp',
            scalars: { Errors: 'count()' },
          }),
        },
      }),
    );
    const sql =
      'SELECT errors FROM (SELECT Errors AS errors, _time_end AS evaluated FROM logs) AS recent';
    const offset = sql.indexOf('SELECT Errors');
    // A detector run: the nested level reads the six hours before the root window's end.
    const run = (end: number) => {
      const window = { timerange: { start: end - 900_000, end } };
      const levels = [
        {
          offset,
          kind: 'select' as const,
          context: { ...window, transform: { window: { value: 6, unit: 'hours' as const } } },
        },
      ];
      return engine.plan(
        engine.compileStatement(
          view,
          testDialect.parseOrRaw(q.uncached, sql, undefined, levels),
          window,
        ),
        { closed: true },
      );
    };
    const first = run(3_600_000_000);
    const later = run(3_600_900_000);
    expect({
      id: later.id === first.id,
      statement: later.statementKey === first.statementKey,
      literal: planSQL(first).includes('3600000000'),
      ends: [first, later].map((plan) => holeValuesByName(plan.holes, plan.values)['_time_end_1']),
    }).toEqual({
      id: true,
      statement: true,
      literal: false,
      ends: [3_600_000_000, 3_600_900_000],
    });
  });
});

/** Installs a global meter provider and returns the exporter and provider. */
function installInMemoryMetrics(): { points: InMemoryMetricExporter; provider: MeterProvider } {
  // Earlier tests in this worker may have cached instruments from the no-op meter.
  metrics.disable();
  resetMeterCache();
  const points = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({ exporter: points, exportIntervalMillis: 60_000 }),
    ],
  });
  metrics.setGlobalMeterProvider(provider);
  return { points, provider };
}

describe('the query cache', () => {
  let points: InMemoryMetricExporter;
  let provider: MeterProvider;

  beforeEach(() => {
    ({ points, provider } = installInMemoryMetrics());
  });

  afterEach(async () => {
    await provider.shutdown();
    metrics.disable();
    resetMeterCache();
  });

  it('counts the results it retains and the bytes they hold', async () => {
    const send = (async () => [{ a: 1 }, { a: 2 }]) as unknown as DBDriver['send'];
    const { driver } = driverWith({ send });
    const engine = createDBEngine(driver, { logger });
    await engine.query('SELECT 1', { kind: 'panel', signal });
    await engine.query('SELECT 1', { kind: 'panel', signal });
    // A workflow result is not retained.
    await engine.query('SELECT 2', { kind: 'workflow', signal });
    await provider.forceFlush();

    const readings = Object.fromEntries(
      (points.getMetrics().at(-1)?.scopeMetrics ?? [])
        .flatMap((scope) => scope.metrics)
        .filter((metric) => metric.descriptor.name.startsWith('noemata.db.cache.'))
        .map((metric) => [
          metric.descriptor.name,
          metric.dataPoints.map((point) => ({ ...point.attributes, value: point.value })),
        ]),
    );
    expect(readings).toEqual({
      [METRIC_DB_CACHE_ENTRIES]: [{ 'db.system.name': 'clickhouse', value: 1 }],
      // The serialized length of the two rows.
      [METRIC_DB_CACHE_BYTES]: [{ 'db.system.name': 'clickhouse', value: 17 }],
    });
  });
});

it('keys signed zeros, NULL, infinities and NaN apart in the query cache', async () => {
  let sends = 0;
  const send = (async () => {
    sends += 1;
    return [];
  }) as unknown as DBDriver['send'];
  const { driver } = driverWith({ send });
  const engine = createDBEngine(driver, { logger });
  const query = (z: unknown) =>
    engine.query(
      { sql: 'SELECT {z:Array(Nullable(Float64))} AS r', parameters: { z } },
      { kind: 'panel', signal },
    );
  for (const z of [
    [0],
    [-0],
    [-0],
    [-0, null],
    [-0, Infinity],
    [-0, -Infinity],
    [-0, Number.NaN],
  ]) {
    await query(z);
  }
  // Seven queries over six distinct values.
  expect(sends).toBe(6);
});

it('keys Map parameters by their entries in the query cache', async () => {
  let sends = 0;
  const send = (async () => {
    sends += 1;
    return [];
  }) as unknown as DBDriver['send'];
  const { driver } = driverWith({ send });
  const engine = createDBEngine(driver, { logger });
  const query = (z: Map<string, number>) =>
    engine.query(
      { sql: "SELECT {z:Map(String, Float64)}['v'] AS r", parameters: { z } },
      { kind: 'panel', signal },
    );
  for (const z of [new Map([['v', 1]]), new Map([['v', 2]]), new Map([['v', 2]])]) {
    await query(z);
  }
  expect(sends).toBe(2);
});

it('executes composed ANY and filtered aggregates without sending or uploading tables', async () => {
  const { driver, send } = driverWith();
  const engine = createDBEngine(driver, { logger });
  const view = await discoveredInstance(engine, buildView({}));
  const tables = new Map([
    [
      'local',
      Table.fromArrays(
        { service: ['a', 'a', 'b'], value: [null, 3, 8], version: [null, 'v1', 'v2'] },
        { types: { value: int32() } },
      ),
    ],
  ]);
  const plan = engine.plan(
    engine.compileStatement(
      view,
      q.uncached.syntax.statement(
        "SELECT service, toFloat64(any(value)) AS reading, concat(service, ': ', any(version)) AS action, sum(value) FILTER (WHERE value > 4) AS total, max(value) FILTER (WHERE value > 4) AS peak, count(*) FILTER (WHERE value > 4) AS samples FROM local GROUP BY service ORDER BY service",
      ),
    ),
    { closed: true },
  );
  const result = await firstValueFrom(engine.execute(plan, { tables }));
  expect(result.toRecords()).toEqual([
    { service: 'a', reading: 3, action: 'a: v1', total: null, peak: null, samples: 0n },
    { service: 'b', reading: 8, action: 'b: v2', total: 8n, peak: 8, samples: 1n },
  ]);
  expect(send).not.toHaveBeenCalled();
});

describe('plan demand records', () => {
  const HOUR = 3_600_000;
  let exporter: InMemoryLogRecordExporter;

  beforeEach(() => {
    logs.disable();
    exporter = new InMemoryLogRecordExporter();
    logs.setGlobalLoggerProvider(
      new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter })] }),
    );
  });

  afterEach(() => {
    logs.disable();
    setStatementPolicy();
  });

  /** The emitted plan demand records: the event name, the plan ID attribute and the parsed body. */
  function records() {
    return exporter.getFinishedLogRecords().map((record) => ({
      eventName: record.eventName,
      plan: record.attributes[ATTR_NOEMATA_DB_PLAN_ID],
      body: JSON.parse(String(record.body)) as unknown,
    }));
  }

  /**
   * An engine whose clock reads `clock.now`, an instance of a view of
   * `otel_logs` with `scalars`, and an engine for instance statements that
   * counts their compiles.
   */
  async function fixture(scalars: Record<string, string> = {}) {
    const clock = { now: Date.UTC(2026, 0, 1, 10, 30) };
    const engine = createDBEngine(driverWith().driver, { logger, now: () => clock.now });
    onTestFinished(() => engine[Symbol.dispose]());
    const instance = await discoveredInstance(
      engine,
      buildView({
        tables: {
          logs: tableBinding({
            table: 'otel_logs',
            timestamp: 'Timestamp',
            scalars: { Service: "ResourceAttributes['service.name']", ...scalars },
            derivedScalars: { Errors: "countIf(SeverityText = 'ERROR')" },
          }),
        },
      }),
    );
    const counted = { compiles: 0 };
    const statements: InstanceStatementEngine = {
      compiler: engine.compiler,
      compileStatement: (...args) => {
        counted.compiles += 1;
        return engine.compileStatement(...args);
      },
      plan: (...args) => engine.plan(...args),
      prepare: (...args) => engine.prepare(...args),
      planDemandTime: () => engine.planDemandTime(),
    };
    return { clock, engine, instance, statements, counted };
  }

  /** `sql` as an instance statement: a template without slots whose body is the parsed select. */
  function statement(sql: string): InstanceStatement {
    const template = q.template(
      'select',
      {},
      () => testDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode,
    );
    return new InstanceStatement(template.bind({}));
  }

  /** The plan ID of `sql` compiled and planned without a prepared statement. */
  function planned(engine: DBEngine, instance: ViewInstanceNode, sql: string): string {
    return engine.plan(
      engine.compileStatement(instance, q.uncached.syntax.statement(sql), CONTEXT),
      { closed: true },
    ).id;
  }

  const GROUPED = 'SELECT Service, Errors FROM logs GROUP BY Service';
  const CONTEXT = { timerange: { start: Date.UTC(2026, 0, 1, 9), end: Date.UTC(2026, 0, 1, 10) } };

  it('reports a prepared plan when it first runs and at its report time of each later hour, once for the statements that share its shape', async () => {
    const { clock, instance, statements, counted } = await fixture();
    const first = statement(GROUPED);
    const second = statement(GROUPED);
    const plans: string[] = [];
    const counts: Record<string, { records: number; compiles: number }> = {};
    const run = (target: InstanceStatement) => {
      plans.push(target.plan(statements, instance, CONTEXT, {}).plan.id);
    };
    const count = (label: string) => {
      counts[label] = { records: records().length, compiles: counted.compiles };
    };
    const start = clock.now;
    run(first);
    count('first run');
    run(first);
    run(second);
    count('same time');
    const due = nextReportTime(plans[0]!, start + HOUR);
    clock.now = due - 1;
    run(first);
    run(second);
    count('before the report time');
    clock.now = due;
    run(second);
    run(first);
    count('at the report time');
    clock.now = due + HOUR - 1;
    run(first);
    count('before the next report time');
    clock.now = due + HOUR;
    run(first);
    run(second);
    count('at the next report time');
    expect({
      due: due > start + HOUR && due <= start + 2 * HOUR,
      offset: due % HOUR === Number.parseInt(plans[0]!.slice(0, 8), 16) % HOUR,
      counts,
      plans: new Set(plans).size,
      records: records(),
    }).toEqual({
      due: true,
      offset: true,
      counts: {
        'first run': { records: 1, compiles: 1 },
        // The second statement compiles once and prepares with the shape that the first reported.
        'same time': { records: 1, compiles: 2 },
        'before the report time': { records: 1, compiles: 2 },
        'at the report time': { records: 2, compiles: 3 },
        'before the next report time': { records: 2, compiles: 3 },
        'at the next report time': { records: 3, compiles: 4 },
      },
      plans: 1,
      records: Array.from({ length: 3 }, () => ({
        eventName: 'noemata.db.plan_demand',
        plan: plans[0],
        body: {
          plan: plans[0],
          levels: [
            {
              table: 'otel_logs',
              view_table: 'fixture#logs',
              timestamp: 'Timestamp',
              group_by: ["ResourceAttributes['service.name']"],
              where: [],
              aggregates: ["countIf(SeverityText = 'ERROR')"],
              rows: ["ResourceAttributes['service.name']"],
            },
          ],
        },
      })),
    });
  });

  it('reports a plan without a prepared statement once per hour', async () => {
    const { clock, engine, instance } = await fixture();
    const grouped = planned(engine, instance, GROUPED);
    planned(engine, instance, GROUPED);
    const ungrouped = planned(engine, instance, 'SELECT Service FROM logs');
    clock.now += HOUR;
    planned(engine, instance, GROUPED);
    expect(records().map((record) => record.plan)).toEqual([grouped, ungrouped, grouped]);
  });

  it('reports nothing under the statement capture mode `none`, and serves a prepared plan without compiling', async () => {
    setStatementPolicy({ mode: 'none' });
    const { clock, engine, instance, statements, counted } = await fixture();
    const prepared = statement(GROUPED);
    prepared.plan(statements, instance, CONTEXT, {});
    clock.now += HOUR;
    prepared.plan(statements, instance, CONTEXT, {});
    planned(engine, instance, GROUPED);
    expect({ records: records(), compiles: counted.compiles }).toEqual({
      records: [],
      compiles: 1,
    });
  });

  it('reports nothing for a record longer than the limit', async () => {
    const long = `'${'x'.repeat(PLAN_DEMAND_MAX_LENGTH)}'`;
    const { engine, instance } = await fixture({ Long: `concat(Body, ${long})` });
    planned(engine, instance, 'SELECT Long FROM logs');
    expect(records()).toEqual([]);
  });

  it('serves a prepared plan that has no record in every later hour without compiling again', async () => {
    const long = `'${'x'.repeat(PLAN_DEMAND_MAX_LENGTH)}'`;
    const { clock, instance, statements, counted } = await fixture({
      Long: `concat(Body, ${long})`,
    });
    const overLength = statement('SELECT Long FROM logs');
    const noViewTable = statement('SELECT 1 AS One');
    const compiles: number[] = [];
    for (let hour = 0; hour < 3; hour++) {
      overLength.plan(statements, instance, CONTEXT, {});
      noViewTable.plan(statements, instance, CONTEXT, {});
      compiles.push(counted.compiles);
      clock.now += 2 * HOUR;
    }
    expect({ records: records(), compiles }).toEqual({ records: [], compiles: [2, 2, 2] });
  });

  it('releases the levels a compile recorded once the engine planned it', async () => {
    const { engine, instance } = await fixture();
    const compiled = engine.compileStatement(
      instance,
      q.uncached.syntax.statement(GROUPED),
      CONTEXT,
    );
    const recorded = compiled.resources.levelTables.length;
    engine.plan(compiled, { closed: true });
    expect({ recorded, kept: compiled.resources.levelTables.length }).toEqual({
      recorded: 1,
      kept: 0,
    });
  });
});
