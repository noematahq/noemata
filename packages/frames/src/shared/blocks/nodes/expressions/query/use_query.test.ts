import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, firstValueFrom, of, type Observable, type Subscription } from 'rxjs';
import { context as otelContext, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { tableFromArrays, timestamp, TimeUnit } from '@uwdata/flechette';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import {
  NodeContextSpanProcessor,
  STATEMENT_IDENTITY_FIELDS,
  withNodeTelemetryContext,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_DB_FILTERS,
  ATTR_NOEMATA_DB_SEMANTIC_LEVELS,
  ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS,
  ATTR_NOEMATA_DB_SEMANTIC_SQL,
  ATTR_NOEMATA_DB_SEMANTIC_STATEMENT,
  ATTR_NOEMATA_DB_TIMERANGE_END,
  ATTR_NOEMATA_DB_TIMERANGE_START,
  ATTR_NOEMATA_DB_TRANSFORM,
  ATTR_NOEMATA_FRAME_ID,
  ATTR_NOEMATA_NODE_ID,
} from '@noemata/telemetry/semconv';
import type { Resolution } from '@noemata/std/resolution.ts';
import {
  DISPLAY_TIMEZONE,
  type AbsoluteTimerange,
} from '@noemata/std/timerange/timerange_types.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import {
  q,
  type QueryNode,
  type QueryRelationNode,
  type QueryRenderContext,
} from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { frameRuntimeRoute } from '../../../../db/frame_runtime_route.ts';
import type { DBQueryContext, FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import type { ViewCompileOptions } from '../../../../db/view_compile_options.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { bucketGrid } from '../../../../time/time_context.ts';
import { Context } from '../../../runtime/context/context.ts';
import { ContextReadLedger } from '../../../runtime/context/context_read_ledger.ts';
import {
  EntryRevalidation,
  EntryRevalidationContext,
} from '../../../runtime/context/entry_revalidation.ts';
import { ScopeOverlay } from '../../../runtime/context/scope_overlay.ts';
import { recordingDependent } from '../../../runtime/context/testing/recording_dependent.ts';
import { BlockRuntimeZone } from '../../../runtime/zone/zone.ts';
import { Hooks } from '../../../runtime/hooks/hooks.ts';
import {
  FrameRuntimeContext,
  RootFrameContext,
  type RootFrame,
} from '../../../runtime/db_runtime_context.ts';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import {
  createTimerangeEvaluation,
  TimerangeContext,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { createExpressionRegistry } from '../../../registry/create_expression_registry.ts';
import {
  compileMockNode,
  compileOverView,
  createMockFrameRuntime,
} from '../../testing/create_mock_db_runtime.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import { UnboundPlaceholderError } from '../../../../db/plan_values_errors.ts';
import { resolvedQueryKey, useQuery, useQueryNode } from './use_query.ts';
import { StructuredNodeQueryNode } from './node_query.ts';

/** A select over the level `from`; the outer level of a nested node query. */
const NESTED_OUTER = queryTemplate(
  'statement',
  { from: 'statement', context: 'context' },
  ({ from, context }, tq) => tq.select({ items: [tq.selectStar()], from, context }),
);
/** A select over `events`; the inner level of a nested node query. */
const NESTED_INNER = queryTemplate('statement', { context: 'context' }, ({ context }, tq) =>
  tq.select({ items: [tq.selectStar()], from: q.uncached.ident('events'), context }),
);

interface CapturedQuery {
  fragment: QueryFragment;
  options?: QueryOptions;
}

function makeTable(rows: Record<string, unknown>[] = [{ x: 1 }]): Table {
  const columns: Record<string, unknown[]> = {};
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      (columns[k] ??= []).push(v);
    }
  }
  return Table.fromArrow(tableFromArrays(columns));
}

/** A bucketed result, as an upstream query would hand it to a shaping one. */
function bucketedInput(): Table {
  const { start, end } = WINDOW;
  return temporalTable({ _time_bucket: [start, start + 60_000], v: [1, 2] }, [
    '_time_bucket',
  ]).withTimeContext({
    window: { start, end },
    effective: { start, end },
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: '_time_bucket', interval: { value: 1, unit: 'minutes' } },
  });
}

/** A minute-aligned five-minute window, so a one-minute grid is exact. */
const WINDOW = { start: 1_800_000_000_000, end: 1_800_000_000_000 + 5 * 60_000 };
/** A comparison offset of the window's own width. */
const FIVE_MINUTES_EARLIER = { value: -5, unit: 'minutes' } as const;

/** Floored to one-minute buckets, whatever the window's own width ideals to. */
const MINUTE_RESOLUTION: Resolution = { high: { min_interval: { value: 1, unit: 'minutes' } } };

/**
 * A result whose `temporal` columns are `Timestamp[MILLISECOND]` — what a
 * `DateTime64(3)` decodes to over Arrow — so the gap-fill grid runs against
 * the types production hands it.
 */
function temporalTable(columns: Record<string, number[]>, temporal: readonly string[]): Table {
  return Table.fromArrays(columns, {
    types: Object.fromEntries(
      temporal.map((name) => [name, timestamp(TimeUnit.MILLISECOND, 'UTC')]),
    ),
  });
}

interface TestEnvOptions {
  result?: Table;
  /** Spy for the zone's invalidation callback (defaults to a no-op). */
  onInvalidate?: () => void;
  /** Replaces the default resolve-immediately execution (e.g. a deferred). */
  execute?: (query: QueryFragment, options?: QueryOptions) => Promise<Table>;
  /**
   * Replaces the default render-the-node view compilation, so a test can make
   * the compiled statement differ from the semantic one (the real pipeline's
   * behaviour, which the mock's identity compile otherwise hides).
   */
  compileViewQuery?: (
    query: QueryNode,
    context?: DBQueryContext,
    relations?: ViewCompileOptions['relations'],
  ) => CompiledQuery;
  /** The view whose scalars declare the result's formats and labels. */
  view?: ParameterizedViewNode;
}

function createTestEnv(overrides?: TestEnvOptions) {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: overrides?.onInvalidate ?? (() => {}),
  });
  const hooks = new Hooks({ id: 'test', zone, context });

  const captured: CapturedQuery[] = [];
  const resultTable = overrides?.result ?? makeTable();

  const compileViewQuery = vi.fn(
    (
      query: QueryNode,
      queryContext?: DBQueryContext,
      relations?: ViewCompileOptions['relations'],
    ): CompiledQuery => {
      return overrides?.compileViewQuery
        ? overrides.compileViewQuery(query, queryContext, relations)
        : compileMockNode(query);
    },
  );

  // `useQuery` executes via `frameRuntime.engine.query` directly (with
  // `format: 'arrow'`), so this is the surface the tests need to observe.
  const engineQuery = vi.fn(
    async (query: QueryFragment, options?: QueryOptions): Promise<Table> => {
      captured.push({ fragment: query, options });
      return overrides?.execute ? overrides.execute(query, options) : resultTable;
    },
  );

  const frameRuntime = createMockFrameRuntime({
    engine: { query: engineQuery },
    compileViewQuery,
    ...(overrides?.view && { view: overrides.view }),
  });

  const registry = createExpressionRegistry();
  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
  // The engine root seeds this; this env builds a bare `Context`.
  const evaluation = createTimerangeEvaluation();
  context.set(TimerangeEvaluationContext, new BehaviorSubject(evaluation));

  return {
    context,
    hooks,
    zone,
    frameRuntime,
    captured,
    engineQuery,
    compileViewQuery,
    resultTable,
    registry,
    evaluation,
  };
}

async function runQuery<T extends Parameters<typeof useQuery>[0]>(
  hooks: Hooks,
  type: T,
  input: Parameters<typeof useQuery>[1],
): Promise<{ result$: Observable<Table>; table: Table }> {
  let result$!: Observable<Table>;
  hooks.cycle(() => {
    result$ = useQuery(type, input, hooks.context);
  });
  const table = await firstValueFrom(result$);
  return { result$, table };
}

function lastCall(captured: CapturedQuery[]): CapturedQuery {
  const entry = captured.at(-1);
  if (!entry) {
    throw new Error('engine.query was not called');
  }
  return entry;
}

function externalData(options?: QueryOptions): Map<string, Table> {
  return options?.data ?? new Map<string, Table>();
}

/** A view declaring one presentation-carrying scalar on a `spans` table. */
function latencyView(): ParameterizedViewNode {
  return parameterizedViewOf({
    spans: {
      table: 'spans',
      scalars: new Map([
        [
          'DurationP95',
          {
            expression: 'quantileOrNull(0.95)(DurationMs)',
            title: 'p95 latency',
            format: 'duration' as const,
          },
        ],
      ]),
    },
  });
}

/** The render contexts down a chain of nested levels in `from`, outermost first. */
function levelContexts(node: QueryNode): (QueryRenderContext | undefined)[] {
  const contexts: (QueryRenderContext | undefined)[] = [];
  let current: QueryNode | undefined = node;
  while (current !== undefined) {
    current = invocationRoot(current);
    if (current.kind === 'syntax') {
      contexts.push(current.body.context);
      break;
    }
    if (!(current.kind === 'select')) {
      break;
    }
    contexts.push(current.body.context);
    const from: QueryRelationNode | undefined = current.body.from;
    current = from !== undefined && from.kind === 'aliased_relation' ? from.body.relation : from;
  }
  return contexts;
}

const nextTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('useQuery', () => {
  test('includes settings in query identity with stable property ordering', () => {
    const { frameRuntime, hooks } = createTestEnv();
    const resolved = {
      plan: frameRuntime.engine.plan(
        frameRuntime.engine.compileStatement(
          frameRuntime.frame.view,
          q.uncached.syntax.statement('SELECT 1'),
        ),
        { closed: true },
      ),
      values: [],
      externalTables: new Map<string, Table>(),
      outputs: null,
    };
    const key = (settings: Record<string, number>) =>
      resolvedQueryKey({ ...resolved, settings: { clickhouse: settings } });
    expect(key({ join_use_nulls: 0 })).not.toBe(key({ join_use_nulls: 1 }));
    expect(key({ max_threads: 2, join_use_nulls: 1 })).toBe(
      key({ join_use_nulls: 1, max_threads: 2 }),
    );
    expect(resolvedQueryKey(resolved)).toBe(resolvedQueryKey({ ...resolved, settings: {} }));
    expect(resolvedQueryKey(resolved)).not.toBe(
      resolvedQueryKey({ ...resolved, timeout: { ms: 100, onTimeout: 'partial' } }),
    );
    expect(resolvedQueryKey(resolved)).not.toBe(
      resolvedQueryKey({ ...resolved, allColumns: true }),
    );
    hooks.dispose();
  });

  test('passes authored statement settings to execution', async () => {
    const { hooks, captured } = createTestEnv();
    const settings = { clickhouse: { join_use_nulls: 1 } };
    await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      settings,
      timeout: { ms: 100, on_timeout: 'partial' },
      all_columns: true,
    });
    expect(lastCall(captured).options).toMatchObject({
      settings,
      timeout: { ms: 100, onTimeout: 'partial' },
      allColumns: true,
    });
    hooks.dispose();
  });

  test('normalizes settings through the active engine dialect before execution', async () => {
    const { hooks, captured, frameRuntime } = createTestEnv();
    const dialect = frameRuntime.engine.queryDialect;
    const normalize = vi
      .spyOn(dialect, 'normalizeQuerySetting')
      .mockImplementation((_name, value) => (value === true ? 1 : value));
    try {
      await runQuery(hooks, '@expr/unbound_query', {
        sql: 'SELECT 1',
        settings: { [dialect.name]: { enabled: true } },
      });
      expect(normalize).toHaveBeenCalledWith('enabled', true);
      expect(lastCall(captured).options?.settings).toEqual({ [dialect.name]: { enabled: 1 } });
    } finally {
      normalize.mockRestore();
      hooks.dispose();
    }
  });

  test('executes plain SQL via engine.query and returns the resulting table', async () => {
    const { hooks, captured, resultTable } = createTestEnv();

    const { table } = await runQuery(hooks, '@expr/unbound_query', 'SELECT 1');

    expect(table).toBe(resultTable);
    expect(lastCall(captured).fragment).toMatchObject({ sql: 'SELECT 1' });

    hooks.dispose();
  });

  test('passes pre-bound parameters through to engine.query', async () => {
    const { hooks, captured } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT {limit:UInt32}',
      parameters: { limit: 100 },
    });

    expect(toFragmentObject(lastCall(captured).fragment).parameters).toEqual({ qp0: 100 });

    hooks.dispose();
  });

  test('resolves context-bound parameter and injects it into engine.query', async () => {
    const { hooks, context, captured } = createTestEnv();

    context.set('svc', new BehaviorSubject<unknown>('my-service'));

    await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM t WHERE svc = {svc:String}',
    });

    // The request binds the context value to the hole of `svc`.
    expect(toFragmentObject(lastCall(captured).fragment).parameters).toEqual({
      qp0: 'my-service',
    });

    hooks.dispose();
  });

  test('a pre-bound parameter keeps its value when a context entry has the same name', async () => {
    const { hooks, context, captured } = createTestEnv();

    context.set('limit', new BehaviorSubject<unknown>(42));

    await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM t LIMIT {limit:UInt32}',
      parameters: { limit: 100 },
    });

    expect(toFragmentObject(lastCall(captured).fragment).parameters).toEqual({ qp0: 100 });

    hooks.dispose();
  });

  test('pre-bound parameters not in context are preserved alongside context-bound ones', async () => {
    const { hooks, context, captured } = createTestEnv();

    context.set('x', new BehaviorSubject<unknown>('ctx-val'));

    await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT {x:String}, {y:Int32}',
      parameters: { y: 99 },
    });

    expect(toFragmentObject(lastCall(captured).fragment).parameters).toEqual({
      qp1: 'ctx-val',
      qp0: 99,
    });

    hooks.dispose();
  });

  test('resolves a context-bound Table and serves the query from it in memory', async () => {
    const table = makeTable([{ id: 1 }, { id: 2 }]);

    const { hooks, context, captured } = createTestEnv();

    context.set('my_data', new BehaviorSubject<unknown>(table));

    const { table: result } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM my_data',
    });

    // The bound table is the query's only source and the planner accepts the
    // shape, so the rows come from it without a database call.
    expect(result.toRecords()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(captured).toEqual([]);

    hooks.dispose();
  });

  test('filters a context-bound table with a context-bound parameter in memory', async () => {
    const table = makeTable([{ id: 1 }, { id: 6 }]);

    const { hooks, context, captured } = createTestEnv();

    context.set('users', new BehaviorSubject<unknown>(table));
    context.set('min_id', new BehaviorSubject<unknown>(5));

    const { table: result } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM users WHERE id > {min_id:UInt32}',
    });

    expect(result.toRecords()).toEqual([{ id: 6 }]);
    expect(captured).toEqual([]);

    hooks.dispose();
  });

  test('ignores table identifiers not in context, and drops a pre-bound value nothing references', async () => {
    const { hooks, captured } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1 FROM external_table',
      parameters: { pre: 'bound' },
    });

    const call = lastCall(captured);
    expect(externalData(call.options).size).toBe(0);
    // The boundary parse carries a bound value on the node that names it; a
    // value no placeholder names has nothing to ride on and is not forwarded.
    expect(toFragmentObject(call.fragment).parameters ?? {}).toEqual({});

    hooks.dispose();
  });

  test('throws when context value used as table is not a Table', async () => {
    const { hooks, context } = createTestEnv();

    context.set('my_table', new BehaviorSubject<unknown>('not-a-table'));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT * FROM my_table' }, hooks.context);
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/referenced as a table/);

    hooks.dispose();
  });

  test('binds a bigint context value as a parameter', async () => {
    const { hooks, context, captured } = createTestEnv();

    // A 64-bit column reads as `bigint`, so a count fed from one query into
    // the next arrives here as one.
    context.set('total', new BehaviorSubject<unknown>(4200n));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {total:UInt64}' }, hooks.context);
    });
    await firstValueFrom(result$);

    expect(toFragmentObject(lastCall(captured).fragment).parameters).toEqual({ qp0: 4200n });

    hooks.dispose();
  });

  test('throws when context value used as parameter is not a scalar', async () => {
    const { hooks, context } = createTestEnv();

    context.set('obj', new BehaviorSubject<unknown>({ nested: true }));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {obj:String}' }, hooks.context);
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/must resolve to a scalar/);

    hooks.dispose();
  });

  test('throws when context value is null for a parameter', async () => {
    const { hooks, context } = createTestEnv();

    context.set('x', new BehaviorSubject<unknown>(null));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {x:String}' }, hooks.context);
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/must resolve to a scalar/);

    hooks.dispose();
  });

  test('accepts boolean, numeric zero, and empty string as scalar parameters', async () => {
    const cases: Array<{ name: string; value: unknown; sqlType: string }> = [
      { name: 'flag', value: true, sqlType: 'Bool' },
      { name: 'val', value: 0, sqlType: 'UInt32' },
      { name: 'name', value: '', sqlType: 'String' },
    ];

    for (const c of cases) {
      const { hooks, context, captured } = createTestEnv();

      context.set(c.name, new BehaviorSubject<unknown>(c.value));

      await runQuery(hooks, '@expr/unbound_query', { sql: `SELECT {${c.name}:${c.sqlType}}` });

      expect(toFragmentObject(lastCall(captured).fragment).parameters).toEqual({ qp0: c.value });

      hooks.dispose();
    }
  });

  test('re-emits when a context-bound parameter changes', async () => {
    const { hooks, context, captured } = createTestEnv();

    const subject = new BehaviorSubject<unknown>(1);
    context.set('x', subject);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {x:Int32}' }, hooks.context);
    });

    const sub = result$.subscribe();

    subject.next(2);
    subject.next(3);

    const seen = captured.map((c) => toFragmentObject(c.fragment).parameters?.['qp0']);
    expect(seen).toEqual([1, 2, 3]);

    sub.unsubscribe();
    hooks.dispose();
  });

  describe('a picker action', () => {
    /** Binds a timerange scope and applies updates in picker order. */
    function bindPickerScope({ context, evaluation }: ReturnType<typeof createTestEnv>) {
      const timerange$ = new BehaviorSubject<AbsoluteTimerange>({ start: 1_000, end: 2_000 });
      context.set(TimerangeContext, timerange$);
      return (next: AbsoluteTimerange) => {
        evaluation.invalidate();
        timerange$.next(next);
      };
    }

    /** Subscribes to one query and keeps it active for the test. */
    function subscribeQuery(
      hooks: Hooks,
      type: Parameters<typeof useQuery>[0],
      input: Parameters<typeof useQuery>[1],
    ): Subscription {
      let result$!: Observable<Table>;
      hooks.cycle(() => {
        result$ = useQuery(type, input, hooks.context);
      });
      return result$.subscribe();
    }

    /** Returns the timerange passed to each view compilation. */
    function compiledWindows(
      compileViewQuery: ReturnType<typeof createTestEnv>['compileViewQuery'],
    ) {
      return compileViewQuery.mock.calls.map(([, queryContext]) => queryContext?.timerange);
    }

    test('plans and executes a query under the ambient window once', async () => {
      const env = createTestEnv();
      const { hooks, captured, compileViewQuery } = env;
      const pick = bindPickerScope(env);
      const sub = subscribeQuery(hooks, '@expr/range_query', 'SELECT 1 AS x');
      await vi.waitFor(() => expect(captured).toHaveLength(1));

      pick({ start: 3_000, end: 4_000 });
      await vi.waitFor(() => expect(captured).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(compiledWindows(compileViewQuery)).toEqual([
        { start: 1_000, end: 2_000 },
        { start: 3_000, end: 4_000 },
      ]);
      expect(captured).toHaveLength(2);

      sub.unsubscribe();
      hooks.dispose();
    });

    test("re-resolves a query's own relative bound once, against the new instant", async () => {
      // The scope's instant is seeded when the env builds it.
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
      const env = createTestEnv();
      const { hooks, captured, compileViewQuery } = env;
      const pick = bindPickerScope(env);
      const sub = subscribeQuery(hooks, '@expr/unbound_query', {
        sql: 'SELECT 1',
        timerange: { start: 'now-1h' },
      });
      await vi.waitFor(() => expect(captured).toHaveLength(1));

      nowSpy.mockReturnValue(9_000_000);
      pick({ start: 3_000, end: 4_000 });
      nowSpy.mockRestore();
      await vi.waitFor(() => expect(captured).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(compiledWindows(compileViewQuery)).toEqual([
        { start: 1_400_000, end: 5_000_000 },
        { start: 5_400_000, end: 9_000_000 },
      ]);
      expect(captured).toHaveLength(2);

      sub.unsubscribe();
      hooks.dispose();
    });

    test('a refresh on an absolute window re-runs the query once', async () => {
      const env = createTestEnv();
      const { hooks, captured, compileViewQuery } = env;
      const pick = bindPickerScope(env);
      const sub = subscribeQuery(hooks, '@expr/range_query', 'SELECT 1 AS x');
      await vi.waitFor(() => expect(captured).toHaveLength(1));

      // The picker's refresh re-publishes an absolute window as a copy with the same bounds.
      pick({ start: 1_000, end: 2_000 });
      await vi.waitFor(() => expect(captured).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(compiledWindows(compileViewQuery)).toEqual([
        { start: 1_000, end: 2_000 },
        { start: 1_000, end: 2_000 },
      ]);
      expect(captured).toHaveLength(2);

      sub.unsubscribe();
      hooks.dispose();
    });
  });

  test('every execution holds a blocking zone task and invalidates the zone at query start', async () => {
    const onInvalidate = vi.fn();
    const releases: Array<() => void> = [];
    const resultTable = makeTable();

    const { hooks, context, zone } = createTestEnv({
      onInvalidate,
      execute: () =>
        new Promise<Table>((resolve) => {
          releases.push(() => resolve(resultTable));
        }),
    });

    const subject = new BehaviorSubject<unknown>(1);
    context.set('x', subject);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {x:Int32}' }, hooks.context);
    });

    // Subscribing (outside the paused cycle) starts the first execution:
    // a blocking task appears and the zone is invalidated immediately.
    const sub = result$.subscribe();
    expect(zone.hasPendingBlockingTasks()).toBe(true);
    expect(onInvalidate).toHaveBeenCalled();

    releases[0]!();
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(zone.hasPendingBlockingTasks()).toBe(false);

    // A context-bound parameter change re-executes through the existing
    // subscription — no hook re-cycle — and must re-enter the blocking state.
    onInvalidate.mockClear();
    subject.next(2);
    expect(zone.hasPendingBlockingTasks()).toBe(true);
    expect(onInvalidate).toHaveBeenCalled();

    releases[1]!();
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(zone.hasPendingBlockingTasks()).toBe(false);

    sub.unsubscribe();
    hooks.dispose();
  });

  /**
   * A query compiled the way an `extend` entry compiles it: under the entry's
   * sub-ledger and with the entry's revalidation bound in scope. Each held
   * execution is released in order through `releases`.
   */
  function createEntryQueryEnv() {
    const releases: Array<() => void> = [];
    const onInvalidate = vi.fn();
    const { hooks, context, zone } = createTestEnv({
      onInvalidate,
      execute: () =>
        new Promise<Table>((resolve) => {
          releases.push(() => resolve(makeTable()));
        }),
    });
    const subject = new BehaviorSubject<unknown>(1);
    context.set('x', subject);

    const entry = new EntryRevalidation();
    const scoped = new ScopeOverlay(context, new Map([[EntryRevalidationContext, of(entry)]]));
    const entryContext = new ContextReadLedger().entry('rows', entry).recording(scoped);
    const reader = recordingDependent();
    entry.attach(reader);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {x:Int32}' }, entryContext);
    });
    const sub = result$.subscribe();
    return { hooks, zone, subject, releases, reader, onInvalidate, sub };
  }

  test('an extend query re-execution marks its entry instead of blocking the compiling zone', async () => {
    const { hooks, zone, subject, releases, reader, onInvalidate, sub } = createEntryQueryEnv();

    // The first execution has no previous result: readers are pending on
    // their own, so neither the zone nor the entry is marked. Settle waits.
    expect(zone.hasPendingBlockingTasks()).toBe(false);
    expect(zone.isSettled()).toBe(false);
    expect(reader.executions).toHaveLength(0);
    expect(onInvalidate).not.toHaveBeenCalled();

    releases[0]!();
    await nextTick();
    expect(zone.isSettled()).toBe(true);

    // A re-execution marks the entry; the compiling zone stays unblocked.
    subject.next(2);
    expect(reader.executions).toHaveLength(1);
    expect(zone.hasPendingBlockingTasks()).toBe(false);
    expect(zone.isSettled()).toBe(false);

    let finished = false;
    void reader.executions[0]!.then(() => {
      finished = true;
    });
    await nextTick();
    expect(finished).toBe(false);

    releases[1]!();
    await nextTick();
    expect(finished).toBe(true);
    expect(zone.isSettled()).toBe(true);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('a replaced execution of an entry query ends its revalidation', async () => {
    const { hooks, subject, releases, reader, sub } = createEntryQueryEnv();
    releases[0]!();
    await nextTick();

    subject.next(2);
    subject.next(3);
    expect(reader.executions).toHaveLength(2);

    const settled = [false, false];
    for (const [index, execution] of reader.executions.entries()) {
      void execution.then(() => {
        settled[index] = true;
      });
    }
    await nextTick();
    expect(settled).toEqual([true, false]);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('re-emits when a context-bound Table changes', async () => {
    const table1 = makeTable([{ id: 1 }]);
    const table2 = makeTable([{ id: 2 }, { id: 3 }]);

    const { hooks, context } = createTestEnv();

    const subject = new BehaviorSubject<unknown>(table1);
    context.set('t', subject);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT * FROM t' }, hooks.context);
    });

    const emitted: Table[] = [];
    const sub = result$.subscribe((table) => emitted.push(table));

    subject.next(table2);

    // Each emission is served in memory from the table bound at the time.
    expect(emitted.map((table) => table.toRecords())).toEqual([
      [{ id: 1 }],
      [{ id: 2 }, { id: 3 }],
    ]);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('updating a binding via setBindingValue triggers re-emission', async () => {
    const { hooks, context, captured } = createTestEnv();

    context.set('x', new BehaviorSubject<unknown>(10));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {x:Int32}' }, hooks.context);
    });

    const sub = result$.subscribe();

    context.setBindingValue('x', 20);
    context.setBindingValue('x', 30);

    const seen = captured.map((c) => toFragmentObject(c.fragment).parameters?.['qp0']);
    expect(seen).toEqual([10, 20, 30]);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('changing one of several context values re-emits with the latest for all', async () => {
    const { hooks, context, captured } = createTestEnv();

    const subjectA = new BehaviorSubject<unknown>(1);
    const subjectB = new BehaviorSubject<unknown>(100);
    context.set('a', subjectA);
    context.set('b', subjectB);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        { sql: 'SELECT {a:Int32}, {b:Int32}' },
        hooks.context,
      );
    });

    const sub = result$.subscribe();

    subjectA.next(2);
    subjectB.next(200);

    const seen = captured.map((c) => {
      const params = toFragmentObject(c.fragment).parameters ?? {};
      return { a: params['qp0'], b: params['qp1'] };
    });
    expect(seen).toEqual([
      { a: 1, b: 100 },
      { a: 2, b: 100 },
      { a: 2, b: 200 },
    ]);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('re-cycle with the same input reference reuses memoized observable', () => {
    const { hooks } = createTestEnv();

    const input = { sql: 'SELECT 1' };

    let result1$!: Observable<Table>;
    hooks.cycle(() => {
      result1$ = useQuery('@expr/unbound_query', input, hooks.context);
    });

    let result2$!: Observable<Table>;
    hooks.cycle(() => {
      result2$ = useQuery('@expr/unbound_query', input, hooks.context);
    });

    expect(result1$).toBe(result2$);

    hooks.dispose();
  });

  test('re-cycle with a different input produces a new observable', async () => {
    const { hooks, captured } = createTestEnv();

    let result1$!: Observable<Table>;
    hooks.cycle(() => {
      result1$ = useQuery('@expr/unbound_query', 'SELECT 1', hooks.context);
    });

    let result2$!: Observable<Table>;
    hooks.cycle(() => {
      result2$ = useQuery('@expr/unbound_query', 'SELECT 2', hooks.context);
    });

    expect(result1$).not.toBe(result2$);

    await firstValueFrom(result2$);
    expect(toFragmentObject(lastCall(captured).fragment).sql).toBe('SELECT 2');

    hooks.dispose();
  });

  test('swapping FrameRuntime routes new executions to the new runtime', async () => {
    const { hooks, context, engineQuery } = createTestEnv();

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', hooks.context);
    });

    const sub = result$.subscribe();

    const engineQueryB = vi.fn(async () => makeTable());
    const frameRuntimeB = createMockFrameRuntime({
      engine: { query: engineQueryB },
      compileViewQuery: (query) => compileMockNode(query),
    });

    const dbSubject = context.get(FrameRuntimeContext) as unknown as BehaviorSubject<
      Observable<FrameRuntime>
    >;
    dbSubject.next(new BehaviorSubject(frameRuntimeB));

    expect(engineQuery).toHaveBeenCalled();
    expect(engineQueryB).toHaveBeenCalled();

    sub.unsubscribe();
    hooks.dispose();
  });

  test('dispose cleans up hook effects without throwing', () => {
    const { hooks, context } = createTestEnv();

    context.set('x', new BehaviorSubject<unknown>(1));

    hooks.cycle(() => {
      useQuery('@expr/unbound_query', { sql: 'SELECT {x:Int32}' }, hooks.context);
    });

    expect(() => hooks.dispose()).not.toThrow();
  });

  test('shareReplay surfaces the latest table to late subscribers', async () => {
    const { hooks, context } = createTestEnv();

    context.set('x', new BehaviorSubject<unknown>(42));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', { sql: 'SELECT {x:Int32}' }, hooks.context);
    });

    const first = await firstValueFrom(result$);
    const second = await firstValueFrom(result$);
    expect(second).toBe(first);

    hooks.dispose();
  });

  test('threads filters from FilterContext into compileViewQuery DBQueryContext', async () => {
    const { hooks, context, compileViewQuery } = createTestEnv();
    const { FilterContext, createFilterAPI } = await import('../../../runtime/filter_context.ts');

    const api = createFilterAPI({});
    const handle = api.add({ expression: "service = 'web'", tables: ['spans'] });
    context.set(FilterContext, new BehaviorSubject(api));

    await runQuery(hooks, '@expr/query', 'SELECT 1');

    const ctx = compileViewQuery.mock.calls.at(-1)?.[1];
    expect(ctx?.filters).toEqual([{ expression: "service = 'web'", tables: ['spans'] }]);

    api.remove(handle);
    hooks.dispose();
  });

  test('drops disabled filters at the query boundary', async () => {
    const { hooks, context, compileViewQuery } = createTestEnv();
    const { FilterContext, createFilterAPI } = await import('../../../runtime/filter_context.ts');

    const api = createFilterAPI({});
    api.add({ expression: "service = 'web'", label: 'service' });
    api.add({ expression: 'status = 500', label: 'status', disabled: true });
    context.set(FilterContext, new BehaviorSubject(api));

    await runQuery(hooks, '@expr/query', 'SELECT 1');

    const ctx = compileViewQuery.mock.calls.at(-1)?.[1];
    expect(ctx?.filters).toEqual([{ expression: "service = 'web'", label: 'service' }]);

    hooks.dispose();
  });

  test('omits filters from DBQueryContext when every registered filter is disabled', async () => {
    const { hooks, context, compileViewQuery } = createTestEnv();
    const { FilterContext, createFilterAPI } = await import('../../../runtime/filter_context.ts');

    const api = createFilterAPI({});
    api.add({ expression: 'status = 500', disabled: true });
    context.set(FilterContext, new BehaviorSubject(api));

    await runQuery(hooks, '@expr/query', 'SELECT 1');

    const ctx = compileViewQuery.mock.calls.at(-1)?.[1];
    expect(ctx?.filters).toBeUndefined();

    hooks.dispose();
  });

  test('omits filters from DBQueryContext when none are registered', async () => {
    const { hooks, compileViewQuery } = createTestEnv();

    await runQuery(hooks, '@expr/query', 'SELECT 1');

    const ctx = compileViewQuery.mock.calls.at(-1)?.[1];
    expect(ctx?.filters).toBeUndefined();

    hooks.dispose();
  });

  test('@expr/unbound_query ignores filters from FilterContext', async () => {
    const { hooks, context, compileViewQuery } = createTestEnv();
    const { FilterContext, createFilterAPI } = await import('../../../runtime/filter_context.ts');

    const api = createFilterAPI({});
    api.add({ expression: 'x = 1' });
    context.set(FilterContext, new BehaviorSubject(api));

    await runQuery(hooks, '@expr/unbound_query', 'SELECT 1');

    const ctx = compileViewQuery.mock.calls.at(-1)?.[1];
    expect(ctx?.filters).toBeUndefined();

    hooks.dispose();
  });

  test('@expr/range_query throws when no TimerangeContext is in scope', async () => {
    const { hooks } = createTestEnv();

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/range_query', 'SELECT 1', hooks.context);
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/timerange/i);

    hooks.dispose();
  });

  test('subquery: nested @expr/unbound_query in `from` is compiled into the executed SQL', async () => {
    const { hooks, captured } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      from: { unbound_query: 'SELECT 1 AS x' },
      select: { as: { total: 'count()' } },
    });

    const sql = toFragmentObject(lastCall(captured).fragment).sql;
    expect(sql).toContain('SELECT 1 AS x');
    expect(sql.toLowerCase()).toContain('count()');

    hooks.dispose();
  });

  test('CTE: nested @expr/unbound_query in `with` is compiled into the executed SQL', async () => {
    const { hooks, captured } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      with: { src: { cte: { unbound_query: 'SELECT 1 AS x' } } },
      from: 'src',
      select: { as: { total: 'count()' } },
    });

    const sql = toFragmentObject(lastCall(captured).fragment).sql;
    expect(sql).toContain('SELECT 1 AS x');
    expect(sql.toLowerCase()).toContain('with');
    expect(sql).toContain('src');

    hooks.dispose();
  });

  test('subquery: nested child SQL is parenthesised when inlined into from:', async () => {
    const { hooks, captured } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      from: { unbound_query: 'SELECT 1 AS x' },
      select: { as: { total: 'count()' } },
    });

    const sql = toFragmentObject(lastCall(captured).fragment).sql;
    expect(sql).toMatch(/FROM \(SELECT 1 AS x\)/);

    hooks.dispose();
  });

  test('compileViewQuery runs once per nesting level with per-level queryContext', async () => {
    const { hooks, compileViewQuery } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          sql: 'SELECT 1 AS x',
          timerange: { start: 500, end: 1500 },
          resolution: 'low',
        },
      },
      select: { as: { total: 'count()' } },
      timerange: { start: 1000, end: 2000 },
    });

    // One compile for the whole tree, under the outer context; the nested
    // level carries its own context on its select node, and the root none.
    expect(compileViewQuery).toHaveBeenCalledTimes(1);
    const [node, context] = compileViewQuery.mock.calls[0]!;
    expect(context).toMatchObject({ timerange: { start: 1000, end: 2000 } });
    expect(context?.resolution).toBeUndefined();
    expect(levelContexts(node)).toEqual([
      undefined,
      expect.objectContaining({ resolution: 'low', timerange: { start: 500, end: 1500 } }),
    ]);

    hooks.dispose();
  });

  test('three-level nesting: each level compiles with its own context', async () => {
    const { hooks, compileViewQuery } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          from: {
            unbound_query: {
              sql: 'SELECT 1 AS x',
              timerange: { start: 100, end: 200 },
            },
          },
          select: 'x',
          timerange: { start: 300, end: 400 },
        },
      },
      select: { as: { total: 'count()' } },
      timerange: { start: 500, end: 600 },
    });

    expect(compileViewQuery).toHaveBeenCalledTimes(1);
    const [node, context] = compileViewQuery.mock.calls[0]!;
    expect(context).toMatchObject({ timerange: { start: 500, end: 600 } });
    // Outer (500-600) as the compile's context → middle (300-400) → innermost
    // (100-200), each nested one on its level.
    expect(levelContexts(node)).toEqual([
      undefined,
      expect.objectContaining({ timerange: { start: 300, end: 400 } }),
      expect.objectContaining({ timerange: { start: 100, end: 200 } }),
    ]);

    hooks.dispose();
  });

  test('range_query nested inside @expr/unbound_query inherits the outer timerange', async () => {
    const { hooks, context, captured } = createTestEnv();
    // Set TimerangeContext so a nested @expr/range_query has something to bind to.
    const { TimerangeContext } = await import('../../../runtime/timerange_context.ts');
    context.set(TimerangeContext, new BehaviorSubject({ start: 1000, end: 2000 }));

    await runQuery(hooks, '@expr/unbound_query', {
      from: { range_query: 'SELECT 1 AS x' },
      select: 'x',
    });

    const sql = toFragmentObject(lastCall(captured).fragment).sql;
    expect(sql).toContain('SELECT 1 AS x');

    hooks.dispose();
  });

  test('throws when a nested @expr/range_query has no TimerangeContext', async () => {
    const { hooks } = createTestEnv();

    let caught: unknown;
    try {
      await runQuery(hooks, '@expr/unbound_query', {
        from: { range_query: 'SELECT 1' },
      });
    } catch (err) {
      caught = err;
    }
    expect(String(caught)).toMatch(/requires TimerangeContext/);

    hooks.dispose();
  });

  test('nested @expr/timeseries_query injects _time_bucket into its own group_by', async () => {
    const { hooks, captured, context } = createTestEnv();
    const { TimerangeContext } = await import('../../../runtime/timerange_context.ts');
    context.set(TimerangeContext, new BehaviorSubject({ start: 1000, end: 2000 }));

    await runQuery(hooks, '@expr/unbound_query', {
      from: {
        timeseries_query: {
          from: 'spans',
          select: { as: { latency: 'avg(Duration)' } },
        },
      },
      select: 'latency',
    });

    const sql = toFragmentObject(lastCall(captured).fragment).sql;
    // The inner compiled fragment should carry the bucket column.
    expect(sql).toContain('_time_bucket');

    hooks.dispose();
  });

  test('re-queries when a value-position @expr/case switches branch', async () => {
    // A case discriminated on a context key must re-query on a branch switch
    // even though its compile scope legitimately memoizes.
    const { hooks, context, captured, registry } = createTestEnv();
    // The registry resolves compilers lazily; preload the ones the nested
    // value expression needs so the cycle doesn't throw BlockSuspendSignal.
    await Promise.all(['@expr/case', '@expr/get', '@expr/literal'].map((t) => registry.get(t)));

    const breakdown = new BehaviorSubject<unknown>('model');
    context.set('breakdown', breakdown);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/query',
        {
          from: 'spans',
          select: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'breakdown' },
                cases: {
                  model: { as: { total: 'count()', Key: 'Model' } },
                  provider: { as: { total: 'count()', Key: 'Provider' } },
                },
              },
            },
          },
          group_by: 'Key',
        },
        hooks.context,
      );
    });

    const sub = result$.subscribe();
    breakdown.next('provider');
    breakdown.next('model');

    const keys = captured.map((c) =>
      toFragmentObject(c.fragment).sql.includes('Provider') ? 'provider' : 'model',
    );
    expect(keys).toEqual(['model', 'provider', 'model']);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('parameters from a nested child propagate through to engine.query', async () => {
    const { hooks, captured } = createTestEnv();

    await runQuery(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          sql: 'SELECT * WHERE n = {p:Int}',
          parameters: { p: 1 },
        },
      },
      select: 'n',
    });

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 1 });

    hooks.dispose();
  });

  test('the stamped grid buckets at the same width the SQL does', async () => {
    // The other half of the bucket-width invariant that
    // `bucket_width_agreement.test.ts` pins on the SQL side: the grid a consumer
    // enumerates comes from the same `resolution`, so a clamp reaches it too.
    // Were it not to, this window would grid at the unclamped 5s width and every
    // chart over it would draw 59 buckets the query never emitted a row for.
    const start = 1_800_000_000_000; // minute-aligned, so the grid is exact
    const { hooks } = createTestEnv({ result: makeTable([{ _time_bucket: start, v: 1 }]) });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end: start + 5 * 60_000 },
      resolution: { high: { min_interval: { value: 1, unit: 'minutes' } } },
    });

    // The rows are the query's own; the buckets it did not emit are the grid's.
    expect([...table].map((row) => Number(row._time_bucket))).toEqual([start]);
    expect(Array.from(bucketGrid(table.meta.time!)!)).toEqual([
      start,
      start + 60_000,
      start + 120_000,
      start + 180_000,
      start + 240_000,
    ]);

    hooks.dispose();
  });

  test('a bucketed result stamps its window, grid, and bucket column', async () => {
    const { start, end } = WINDOW;
    const { hooks } = createTestEnv({
      result: temporalTable({ _time_bucket: [start], v: [1] }, ['_time_bucket']),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end },
      resolution: MINUTE_RESOLUTION,
    });

    // The query returned no per-row timestamp, so the context names only the
    // bucket it grouped on.
    expect(table.meta.time).toEqual({
      window: { start, end },
      effective: { start, end },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: '_time_bucket', interval: { value: 1, unit: 'minutes' } },
    });

    // The window rides on the metadata alone — nothing is appended to the rows.
    expect(table.names).toEqual(['_time_bucket', 'v']);

    hooks.dispose();
  });

  test('the stamped timezone is the one the query ran under', async () => {
    const { start, end } = WINDOW;
    const { hooks, compileViewQuery } = createTestEnv({
      result: temporalTable({ _time_bucket: [start], v: [1] }, ['_time_bucket']),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end },
      resolution: MINUTE_RESOLUTION,
    });

    // The context the query compiled under names the timezone, so the stamp
    // reports a threaded value rather than `timeContextFrom`'s fallback — the
    // buckets the database aligned and the grid the client builds come from
    // one decision.
    const [, queryContext] = compileViewQuery.mock.calls[0]!;
    expect(queryContext?.timezone).toBe(DISPLAY_TIMEZONE);
    expect(table.meta.time?.timezone).toBe(DISPLAY_TIMEZONE);

    hooks.dispose();
  });

  test('a bucketed result comes back in bucket order', async () => {
    // A parallel `GROUP BY` returns its buckets in whatever order the
    // aggregation finished in; a chart draws a path in row order.
    const { start, end } = WINDOW;
    const { hooks } = createTestEnv({
      result: temporalTable(
        { _time_bucket: [start + 120_000, start, start + 60_000], v: [3, 1, 2] },
        ['_time_bucket'],
      ),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end },
      resolution: MINUTE_RESOLUTION,
    });

    expect([...table].map((row) => Number(row._time_bucket))).toEqual([
      start,
      start + 60_000,
      start + 120_000,
    ]);
    expect([...table].map((row) => row.v)).toEqual([1, 2, 3]);

    hooks.dispose();
  });

  test('a bucketed result whose statement orders it by the bucket is not sorted again', async () => {
    // The rows are out of bucket order on purpose: the statement's `ORDER BY`
    // decides, so the result keeps the order the database returned.
    const { start, end } = WINDOW;
    const { hooks } = createTestEnv({
      result: temporalTable({ _time_bucket: [start + 60_000, start], v: [2, 1] }, ['_time_bucket']),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT _time_bucket, v FROM t ORDER BY _time_bucket',
      timerange: { start, end },
      resolution: MINUTE_RESOLUTION,
    });

    expect({ v: [...table].map((row) => row.v), ordering: table.ordering }).toEqual({
      v: [2, 1],
      ordering: [{ column: '_time_bucket', direction: 'asc' }],
    });

    hooks.dispose();
  });

  test('a shifted result stamps the shift a consumer re-bases it by', async () => {
    const { start, end } = WINDOW;
    const { hooks, context } = createTestEnv({
      result: temporalTable({ _ts: [start - 4 * 60_000], v: [1] }, ['_ts']),
    });
    context.set(
      TimerangeContext,
      new BehaviorSubject({ ...WINDOW, comparison: FIVE_MINUTES_EARLIER }),
    );

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end, transform: { shift: 'previous_period' } },
    });

    expect(table.meta.time).toEqual({
      window: { start, end },
      effective: { start: start - 5 * 60_000, end: start },
      shiftMs: 5 * 60_000,
      timezone: 'UTC',
      timestampColumn: '_ts',
    });

    expect(table.names).toEqual(['_ts', 'v']);

    hooks.dispose();
  });

  test('a bucketed shifted result grids over its own window', async () => {
    // Both halves at once: the buckets come from the shifted window the rows
    // sit in, and the shift the consumer maps them back onto the displayed one by.
    const { start, end } = WINDOW;
    const { hooks, context } = createTestEnv({
      result: temporalTable({ _time_bucket: [start - 5 * 60_000, start - 3 * 60_000], v: [1, 2] }, [
        '_time_bucket',
      ]),
    });
    context.set(
      TimerangeContext,
      new BehaviorSubject({ ...WINDOW, comparison: FIVE_MINUTES_EARLIER }),
    );

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end, transform: { shift: 'previous_period' } },
      resolution: MINUTE_RESOLUTION,
    });

    expect(table.meta.time).toEqual({
      window: { start, end },
      effective: { start: start - 5 * 60_000, end: start },
      shiftMs: 5 * 60_000,
      timezone: 'UTC',
      buckets: { column: '_time_bucket', interval: { value: 1, unit: 'minutes' } },
    });

    // The grid a consumer completes is the effective window's five one-minute
    // buckets, not the displayed window's.
    const grid = Array.from(bucketGrid(table.meta.time!)!);
    expect(grid).toEqual([
      start - 5 * 60_000,
      start - 4 * 60_000,
      start - 3 * 60_000,
      start - 2 * 60_000,
      start - 60_000,
    ]);
    // Every bucket lands inside the displayed window once the shift is applied.
    const aligned = grid.map((bucket) => bucket + table.meta.time!.shiftMs);
    expect(aligned.every((value) => value >= start && value < end)).toBe(true);

    hooks.dispose();
  });

  test('a query that only shapes a bucketed input keeps its grid', async () => {
    // The `limit` / `where` wrapper a plot mark builds around a resolved table,
    // and any authored `SELECT * FROM <timeseries>`: the outer query aggregates
    // nothing, so its own context would report a window with no grid and every
    // consumer of one would quietly do nothing.
    const { start, end } = WINDOW;
    const input = bucketedInput();
    const { hooks, context } = createTestEnv({
      result: temporalTable({ _time_bucket: [start], v: [1] }, ['_time_bucket']),
    });
    context.set('series', new BehaviorSubject<unknown>(input));

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM series',
      timerange: { start, end },
    });

    // The input's grid, but not its licence to complete it: the outer query is
    // the one that shaped these rows.
    expect(table.meta.time).toEqual({
      ...input.meta.time,
      buckets: { ...input.meta.time!.buckets! },
    });
    hooks.dispose();
  });

  test('a shaping query displays the window it was asked for', async () => {
    // Same rows, a different window in scope: the grid and the range the rows
    // cover stay the input's, and only what the consumer displays moves.
    const { start } = WINDOW;
    const input = bucketedInput();
    const { hooks, context } = createTestEnv({
      result: temporalTable({ _time_bucket: [start], v: [1] }, ['_time_bucket']),
    });
    context.set('series', new BehaviorSubject<unknown>(input));

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM series',
      timerange: { start: start - 60_000, end: start + 60_000 },
    });

    expect(table.meta.time).toEqual({
      ...input.meta.time,
      window: { start: start - 60_000, end: start + 60_000 },
      buckets: { ...input.meta.time!.buckets! },
    });
    hooks.dispose();
  });

  test('a query with its own resolution re-buckets rather than inheriting', async () => {
    const { start, end } = WINDOW;
    const { hooks, context } = createTestEnv({
      result: temporalTable({ _time_bucket: [start], v: [1] }, ['_time_bucket']),
    });
    context.set('series', new BehaviorSubject<unknown>(bucketedInput()));

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM series',
      timerange: { start, end },
      resolution: MINUTE_RESOLUTION,
    });

    // Its own grid over the whole window, rather than the input's — and its own
    // to complete, since it did the aggregating.
    expect(table.meta.time?.buckets).toEqual({
      column: '_time_bucket',
      interval: { value: 1, unit: 'minutes' },
    });
    expect(bucketGrid(table.meta.time!)).toHaveLength(5);
    hooks.dispose();
  });

  test('a join of two bucketed inputs derives its own context', async () => {
    // Two grids have no single answer, so the outer query describes itself —
    // which here means a window and nothing else.
    const { start, end } = WINDOW;
    const { hooks, context } = createTestEnv({
      result: makeTable([{ v: 1 }]),
    });
    context.set('left', new BehaviorSubject<unknown>(bucketedInput()));
    context.set('right', new BehaviorSubject<unknown>(bucketedInput()));

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT * FROM left JOIN right USING (_time_bucket)',
      timerange: { start, end },
    });

    expect(table.meta.time).toEqual({
      window: { start, end },
      effective: { start, end },
      shiftMs: 0,
      timezone: 'UTC',
    });
    hooks.dispose();
  });

  test('a projection that drops the bucket derives its own context', async () => {
    const { start, end } = WINDOW;
    const { hooks, context } = createTestEnv({
      result: makeTable([{ v: 1 }]),
    });
    context.set('series', new BehaviorSubject<unknown>(bucketedInput()));

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT v FROM series',
      timerange: { start, end },
    });

    expect(table.meta.time?.buckets).toBeUndefined();
    hooks.dispose();
  });

  test('a bucket the result does not carry is not stamped as its grid', async () => {
    // Raw timeseries SQL that never projected `_time_bucket`: there is no
    // column to complete a grid on, whatever resolution the query asked for.
    const { start, end } = WINDOW;
    const { hooks } = createTestEnv({ result: makeTable([{ svc: 'a', v: 1 }]) });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT 1',
      timerange: { start, end },
      resolution: MINUTE_RESOLUTION,
    });

    expect(table.meta.time?.buckets).toBeUndefined();
    expect(table.names).toEqual(['svc', 'v']);
    hooks.dispose();
  });

  test('a result column that names a view scalar carries its declared presentation', async () => {
    const { hooks } = createTestEnv({
      view: latencyView(),
      result: makeTable([{ DurationP95: 1200, Rows: 3 }]),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      sql: 'SELECT DurationP95, count() AS Rows FROM spans',
    });

    expect(table.columnMeta).toEqual({
      DurationP95: { label: 'p95 latency', format: 'duration' },
    });

    hooks.dispose();
  });

  test('fails on a placeholder of a view scalar that nothing binds, though the block context holds its name', async () => {
    const view = parameterizedViewOf({
      spans: {
        table: 'spans',
        scalars: new Map([
          ['Fast', { title: 'Fast', expression: 'DurationMs < {threshold_ms:Float64}' }],
        ]),
      },
    });
    const { hooks, context, captured } = createTestEnv({
      view,
      compileViewQuery: compileOverView(view),
    });
    // A view's placeholders are not resolved from a block context.
    context.set('threshold_ms', new BehaviorSubject<unknown>(250));

    const error = await runQuery(hooks, '@expr/query', {
      sql: 'SELECT countIf(Fast) AS fast FROM spans',
    }).catch((thrown: unknown) => thrown);

    expect({
      placeholder: UnboundPlaceholderError.is(error) ? error.placeholder : error,
      queries: captured.length,
    }).toEqual({ placeholder: 'threshold_ms', queries: 0 });
    hooks.dispose();
  });

  test('raw SQL and a structured select stamp a projected scalar the same way', async () => {
    // The match is on the name the result came back under, so the two authoring
    // forms cannot disagree about what a column means.
    const result = makeTable([{ DurationP95: 1200 }]);
    const raw = createTestEnv({ view: latencyView(), result });
    const structured = createTestEnv({ view: latencyView(), result });

    const rawTable = (
      await runQuery(raw.hooks, '@expr/unbound_query', {
        sql: 'SELECT DurationP95 FROM spans',
      })
    ).table;
    const structuredTable = (
      await runQuery(structured.hooks, '@expr/unbound_query', {
        from: 'spans',
        select: 'DurationP95',
      })
    ).table;

    expect(rawTable.columnMeta).toEqual(structuredTable.columnMeta);
    expect(structuredTable.columnMeta).toEqual({
      DurationP95: { label: 'p95 latency', format: 'duration' },
    });

    raw.hooks.dispose();
    structured.hooks.dispose();
  });

  test('an output alias of a scalar carries the scalar presentation', async () => {
    const { hooks } = createTestEnv({
      view: latencyView(),
      result: makeTable([{ Latency: 1200, Seconds: 1.2 }]),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      from: 'spans',
      select: [{ as: { Latency: 'DurationP95' } }, { as: { Seconds: 'DurationP95 / 1000' } }],
    });

    expect(table.columnMeta).toEqual({ Latency: { label: 'p95 latency', format: 'duration' } });

    hooks.dispose();
  });

  test('an alias of a column that a subquery computes carries no scalar presentation', async () => {
    const { hooks } = createTestEnv({
      view: latencyView(),
      result: makeTable([{ Seconds: 1.2 }]),
    });

    const { table } = await runQuery(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: { from: 'spans', select: { as: { DurationP95: 'DurationP95 / 1000' } } },
      },
      select: { as: { Seconds: 'DurationP95' } },
    });

    expect(table.columnMeta).toEqual({});

    hooks.dispose();
  });

  test("a relative window doesn't drift when a non-timerange input re-emits", async () => {
    // The relative bound resolves against the ambient window's own instant, not
    // against a clock read per instruction. Were it the latter, each `breakdown`
    // change would shift the resolved window by the elapsed time and re-key an
    // otherwise-identical query into a fresh `QueryCache` entry — a guaranteed
    // miss on every filter or value-position change, for queries that are
    // typically the expensive unbounded ones.
    const { hooks, context, registry, compileViewQuery } = createTestEnv();
    await Promise.all(['@expr/case', '@expr/get', '@expr/literal'].map((t) => registry.get(t)));
    const { TimerangeContext } = await import('../../../runtime/timerange_context.ts');
    context.set(
      TimerangeContext,
      new BehaviorSubject({ start: 1_400_000, end: 5_000_000, from: 'now-1h', to: 'now' }),
    );

    const breakdown = new BehaviorSubject<unknown>('model');
    context.set('breakdown', breakdown);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          from: 'spans',
          timerange: { start: 'now-1h' },
          select: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'breakdown' },
                cases: { model: { as: { Key: 'Model' } }, provider: { as: { Key: 'Provider' } } },
              },
            },
          },
        },
        hooks.context,
      );
    });

    const sub = result$.subscribe();
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      // Each re-emission reads a wall clock that has visibly moved on.
      nowSpy.mockReturnValue(Date.now() + 60_000);
      breakdown.next('provider');
      nowSpy.mockReturnValue(Date.now() + 120_000);
      breakdown.next('model');
    } finally {
      nowSpy.mockRestore();
    }

    const windows = compileViewQuery.mock.calls.map(([, queryContext]) => queryContext?.timerange);
    expect(windows.length).toBe(3);
    expect(new Set(windows.map((w) => `${w?.start}-${w?.end}`)).size).toBe(1);

    sub.unsubscribe();
    hooks.dispose();
  });
});

describe('cancellation', () => {
  test('a superseded query aborts, and so does an abandoned one', async () => {
    // The result now travels paired with its query context, so it passes through
    // one more operator on its way out of `trackQueryInZone`. That must not sit
    // between the subscription and the abort: a switched-away or dropped query
    // has to reach `runAbortable`'s teardown and cancel the request.
    const inFlight: AbortSignal[] = [];
    const { hooks, context, registry } = createTestEnv({
      // Never resolves, so each execution is still in flight when it is dropped.
      execute: (_query, options) =>
        new Promise<Table>(() => {
          if (options?.signal) {
            inFlight.push(options.signal);
          }
        }),
    });
    await Promise.all(['@expr/case', '@expr/get', '@expr/literal'].map((t) => registry.get(t)));

    const breakdown = new BehaviorSubject<unknown>('model');
    context.set('breakdown', breakdown);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          from: 'spans',
          select: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'breakdown' },
                cases: { model: { as: { Key: 'Model' } }, provider: { as: { Key: 'Provider' } } },
              },
            },
          },
        },
        hooks.context,
      );
    });

    const sub = result$.subscribe();
    await vi.waitFor(() => expect(inFlight.length).toBe(1));
    expect(inFlight[0]!.aborted).toBe(false);

    // Superseded by a new resolved query: the switchMap drops the old one.
    breakdown.next('provider');
    await vi.waitFor(() => expect(inFlight.length).toBe(2));
    expect(inFlight[0]!.aborted).toBe(true);

    // Abandoned by its consumer.
    expect(inFlight[1]!.aborted).toBe(false);
    sub.unsubscribe();
    expect(inFlight[1]!.aborted).toBe(true);

    hooks.dispose();
  });
});

describe('query span attribution', () => {
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
    // Clear any globals another file in this worker registered
    // (first-write-wins) so our providers land.
    trace.disable();
    otelContext.disable();

    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    otelContext.setGlobalContextManager(contextManager);

    exporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({
        spanProcessors: [new NodeContextSpanProcessor(), new SimpleSpanProcessor(exporter)],
      }),
    );
  });

  afterEach(() => {
    trace.disable();
    otelContext.disable();
  });

  /** An env whose engine.query starts a span, like the real DB client. */
  function createTracingEnv() {
    return createTestEnv({
      execute: (query, options) => {
        void query;
        void options;
        trace.getTracer('db').startSpan('SELECT').end();
        return Promise.resolve(makeTable());
      },
    });
  }

  function spanNodeIds(): (string | undefined)[] {
    return exporter
      .getFinishedSpans()
      .filter((s) => s.name === 'SELECT')
      .map((s) => s.attributes[ATTR_NOEMATA_NODE_ID] as string | undefined);
  }

  test('attributes every execution to the subscribing node — switchMap re-executions included', async () => {
    const env = createTracingEnv();
    const { TimerangeContext } = await import('../../../runtime/timerange_context.ts');
    const timerange = new BehaviorSubject<AbsoluteTimerange>({ start: 0, end: 1_000 });
    env.context.set(TimerangeContext, timerange);

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', env.hooks.context);
    });

    // Subscribe as a consuming block's cycle would: under its node context.
    const tables: Table[] = [];
    let subscription!: Subscription;
    withNodeTelemetryContext(
      { nodeId: '$/panel/3', nodePath: () => '$/panel/3', nodeType: null },
      () => {
        subscription = result$.subscribe((table) => tables.push(table));
      },
    );
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    // A timerange change re-executes through the LIVE subscription — no
    // reducer cycle, no ambient node context at the emission.
    timerange.next({ start: 1_000, end: 2_000 });
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(2));

    const nodeIds = spanNodeIds();
    expect(nodeIds.length).toBeGreaterThanOrEqual(2);
    expect(new Set(nodeIds)).toEqual(new Set(['$/panel/3']));

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('stamps the frame id on every query execution', async () => {
    const env = createTracingEnv();
    const expectedFrameId = env.frameRuntime.frame.route?.frameId;
    const { TimerangeContext } = await import('../../../runtime/timerange_context.ts');
    const timerange = new BehaviorSubject<AbsoluteTimerange>({ start: 0, end: 1_000 });
    env.context.set(TimerangeContext, timerange);

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', env.hooks.context);
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));
    timerange.next({ start: 1_000, end: 2_000 });
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(2));

    const frameIds = exporter
      .getFinishedSpans()
      .filter((s) => s.name === 'SELECT')
      .map((s) => s.attributes[ATTR_NOEMATA_FRAME_ID]);
    expect(frameIds.length).toBeGreaterThanOrEqual(2);
    expect(new Set(frameIds)).toEqual(new Set([expectedFrameId]));

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('stamps the lazily-rendered semantic SQL and the query context onto the span', async () => {
    const env = createTracingEnv();

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        { sql: 'SELECT 1', timerange: { start: 1_000, end: 5_000 } },
        env.hooks.context,
      );
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    // Semantic SQL is rendered lazily by the span processor (never on the
    // execution path); the run-time window is lifted from DBQueryContext.
    expect(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_SQL]).toBe('SELECT 1');
    expect(span.attributes[ATTR_NOEMATA_DB_TIMERANGE_START]).toBe(1_000);
    expect(span.attributes[ATTR_NOEMATA_DB_TIMERANGE_END]).toBe(5_000);

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('stamps the timerange transform onto the span as JSON', async () => {
    const env = createTracingEnv();

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          sql: 'SELECT 1',
          timerange: {
            start: 1_000,
            end: 5_000,
            transform: { shift: { value: -1, unit: 'hours' } },
          },
        },
        env.hooks.context,
      );
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    expect(span.attributes[ATTR_NOEMATA_DB_TRANSFORM]).toBe(
      '{"shift":{"unit":"hours","value":-1}}',
    );

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('records the context of a nested level that has its own window', async () => {
    const env = createTracingEnv();

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          from: {
            query: {
              sql: 'SELECT 1 AS a',
              timerange: { transform: { window: { value: 6, unit: 'hours' } } },
            },
          },
          select: ['a'],
          timerange: { start: 1_000, end: 100_000_000 },
        },
        env.hooks.context,
      );
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    const statement = String(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_STATEMENT]);
    const levels = JSON.parse(String(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_LEVELS])) as {
      offset: number;
    }[];
    expect(
      levels.map(({ offset, ...context }) => ({
        text: statement.slice(offset, offset + 13),
        context,
      })),
    ).toEqual([
      {
        text: 'SELECT 1 AS a',
        context: expect.objectContaining({ transform: { window: { value: 6, unit: 'hours' } } }),
      },
    ]);

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('records the context a node query run gives its nested level', async () => {
    const env = createTracingEnv();
    const end = Date.parse('2026-11-04T12:00:00Z');
    env.context.set(
      TimerangeContext,
      new BehaviorSubject<AbsoluteTimerange>({ start: end - 6 * 3_600_000, end }),
    );
    // The inner level reads the trailing hour of the window.
    const query = new StructuredNodeQueryNode({
      levels: [
        { tag: 'query', options: {}, parent: null },
        {
          tag: 'query',
          options: { transform: { window: { value: 1, unit: 'hours' } } },
          parent: 0,
        },
      ],
      statement: ([outer, inner]) =>
        NESTED_OUTER.bind({ from: NESTED_INNER.bind({ context: inner }), context: outer }),
    });

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQueryNode(query, env.hooks.context);
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));
    subscription.unsubscribe();
    env.hooks.dispose();

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    const statement = String(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_STATEMENT]);
    const levels = String(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_LEVELS]);
    expect({
      statement,
      levels: JSON.parse(levels) as unknown,
    }).toEqual({
      statement: 'SELECT * FROM (SELECT * FROM events)',
      levels: [
        {
          offset: statement.indexOf('SELECT * FROM events'),
          kind: 'select',
          timerange_start: end - 6 * 3_600_000,
          timerange_end: end,
          timezone: 'UTC',
          transform: { window: { value: 1, unit: 'hours' } },
        },
      ],
    });
  });

  test('records no levels for a statement without nested contexts', async () => {
    const env = createTracingEnv();

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', env.hooks.context);
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    expect(span.attributes).not.toHaveProperty(ATTR_NOEMATA_DB_SEMANTIC_LEVELS);

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('substitutes context-bound values into the semantic SQL', async () => {
    // The value only exists downstream of `resolveQueryBindings`, so this is
    // what proves the producer is built below the bindings rather than beside
    // the render: without it the statement is a hole no reader can fill.
    const env = createTracingEnv();
    env.context.set('svc', new BehaviorSubject<unknown>('checkout'));

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        'SELECT * FROM t WHERE ServiceName = {svc:String}',
        env.hooks.context,
      );
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    expect(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_SQL]).toBe(
      "SELECT * FROM t WHERE ServiceName = 'checkout'",
    );
    // The parameterized statement and bound values support replanning.
    expect(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_STATEMENT]).toBe(
      'SELECT * FROM t WHERE ServiceName = {svc:String}',
    );
    expect(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS]).toBe('{"svc":"checkout"}');

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('stamps the filters of the query context onto the span', async () => {
    const env = createTracingEnv();
    const { FilterContext, createFilterAPI } = await import('../../../runtime/filter_context.ts');
    const api = createFilterAPI({});
    api.add({ expression: "service = 'web'", tables: ['spans'] });
    env.context.set(FilterContext, new BehaviorSubject(api));

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/query', 'SELECT 1', env.hooks.context);
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    expect(span.attributes[ATTR_NOEMATA_DB_FILTERS]).toBe(
      '[{"sql":"service = \'web\'","tables":["spans"]}]',
    );

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('plans once, with the names of the tables bound from context', async () => {
    const env = createTestEnv();
    env.context.set('visible', new BehaviorSubject<unknown>(makeTable([{ id: 1, rank: 2 }])));

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        'SELECT * FROM t WHERE id IN (SELECT id FROM visible)',
        env.hooks.context,
      );
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    expect(env.compileViewQuery.mock.calls.map(([, , relations]) => relations)).toEqual([
      new Set(['visible']),
    ]);

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('never substitutes a value the semantic statement does not reference', async () => {
    // `resolveQueryBindings` returns the COMPILED query's parameters, whose
    // anonymous names are allocated in a different render pass — letting one
    // through would inline the wrong value under a colliding name.
    const env = createTestEnv({
      execute: () => {
        trace.getTracer('db').startSpan('SELECT').end();
        return Promise.resolve(makeTable());
      },
      compileViewQuery: () => ({
        node: q.uncached.syntax.statement({
          sql: 'SELECT 1 WHERE x = {p_0:String}',
          parameters: { p_0: 'compiled-only' },
        }),
        parameters: {},
        interning: q.process,
        resources: [],
      }),
    });

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', env.hooks.context);
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    expect(span.attributes[ATTR_NOEMATA_DB_SEMANTIC_SQL]).toBe('SELECT 1');

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  /** Runs one query in `env` and returns the identity attributes of its statement span. */
  async function statementIdentityAttributes(
    env: ReturnType<typeof createTracingEnv>,
  ): Promise<Record<string, unknown>> {
    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', env.hooks.context);
    });
    const tables: Table[] = [];
    const subscription = result$.subscribe((table) => tables.push(table));
    await vi.waitFor(() => expect(tables.length).toBeGreaterThanOrEqual(1));
    subscription.unsubscribe();
    env.hooks.dispose();
    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'SELECT');
    return Object.fromEntries(
      STATEMENT_IDENTITY_FIELDS.flatMap(({ logKey, attribute }) =>
        span!.attributes[attribute] === undefined ? [] : [[logKey, span!.attributes[attribute]]],
      ),
    );
  }

  test('records the root route and page, and the frame the query ran under', async () => {
    // A query in an embedded `@block/frame` on an inherited route: the root
    // frame names the rendered route and page, the runtime names the query frame.
    const env = createTracingEnv();
    const queryFrame = env.frameRuntime.frame.route!;
    env.context.set(
      RootFrameContext,
      new BehaviorSubject<RootFrame>({
        route: frameRuntimeRoute({
          routeId: 'services/{ServiceName}/+/report',
          frameId: 'services/checkout/+/report',
          hostFrameId: 'services/checkout',
          viewSourceId: 'services/{ServiceName}',
        }),
        pageId: '+/report',
        local: false,
      }),
    );
    expect(await statementIdentityAttributes(env)).toEqual({
      route: 'services/{ServiceName}/+/report',
      frame_id: 'services/checkout/+/report',
      page_id: '+/report',
      query_route: queryFrame.routeId,
      query_frame_id: queryFrame.frameId,
      query_frame_document_id: queryFrame.viewSourceId,
    });
  });

  test('records the query frame as the route when no root frame is seeded', async () => {
    const env = createTracingEnv();
    const queryFrame = env.frameRuntime.frame.route!;
    expect(await statementIdentityAttributes(env)).toEqual({
      route: queryFrame.routeId,
      frame_id: queryFrame.frameId,
      query_route: queryFrame.routeId,
      query_frame_id: queryFrame.frameId,
      query_frame_document_id: queryFrame.viewSourceId,
    });
  });

  test('records only the page and the query frame under a root without a route', async () => {
    // A notebook cell that names a frame.
    const env = createTracingEnv();
    const queryFrame = env.frameRuntime.frame.route!;
    env.context.set(
      RootFrameContext,
      new BehaviorSubject<RootFrame>({ route: null, pageId: 'notes/latency.md', local: false }),
    );
    expect(await statementIdentityAttributes(env)).toEqual({
      page_id: 'notes/latency.md',
      query_route: queryFrame.routeId,
      query_frame_id: queryFrame.frameId,
      query_frame_document_id: queryFrame.viewSourceId,
    });
  });

  test('falls back to the compiling scope when nothing is ambient at subscribe', async () => {
    const env = createTracingEnv();

    let result$!: Observable<Table>;
    env.hooks.cycle(() => {
      result$ = useQuery('@expr/unbound_query', 'SELECT 1', env.hooks.context);
    });

    const table = await firstValueFrom(result$);
    expect(table.numRows).toBeGreaterThan(0);

    // `createTestEnv` names its hooks scope `test`.
    expect(new Set(spanNodeIds())).toEqual(new Set(['test']));

    env.hooks.dispose();
  });
});
