import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { useReadableContext } from '../../runtime/hooks/use_readable_context.ts';
import type { DBQueryContext } from '../../../db/frame_runtime.ts';
import { TIME_BUCKET } from '../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../db/query_options.ts';
import { FrameRuntimeContext } from '../../runtime/db_runtime_context.ts';
import {
  createTimerangeEvaluation,
  TimerangeContext,
  TimerangeEvaluationContext,
} from '../../runtime/timerange_context.ts';
import { useCompiler } from '../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../testing/create_compiler_env.ts';
import { createMockFrameRuntime, compileMockNode } from '../testing/create_mock_db_runtime.ts';
import { parameterizedViewOf } from '../../../testing/view_fixtures.ts';
import { mergeSeriesClauses } from './series_source.ts';

/**
 * A value expression the ClickHouse dialect refuses to plan locally, so
 * a test asserting `engineQuery` was called can trust that the compiler
 * really routed through the engine. Kept distinct from any real CH
 * function so a later dialect PR that recognizes `sipHash64` (the
 * previous choice) does not silently flip these assertions.
 */
const UNPLANNABLE_VALUE = '__noemata_test_unplannable__(requests)';

describe('mergeSeriesClauses', () => {
  const props = (value: string, by: string[] = [], along?: string) => ({ value, along, by });

  test('a bucketing body selects and groups the props it does not already project', () => {
    expect(
      mergeSeriesClauses('timeseries_query', undefined, undefined, props('count()', ['svc'])),
    ).toEqual({
      // The computed value is aliased to its text; the bare dimension is
      // projected verbatim so it cannot shadow a view scalar of that name.
      select: [{ as: { 'count()': 'count()' } }, 'svc'],
      group_by: ['svc'],
    });
  });

  test('an authored alias covers a bare prop, and an authored dimension is kept', () => {
    const merged = mergeSeriesClauses(
      'timeseries_query',
      { as: { p95: 'quantile(0.95)(Duration)' } },
      'ServiceName',
      props('p95', ['ServiceName']),
    );
    expect(merged).toEqual({
      select: { as: { p95: 'quantile(0.95)(Duration)' } },
      group_by: ['ServiceName'],
    });
  });

  test('a non-bucketing body without a select appends computed props to a star', () => {
    expect(mergeSeriesClauses('query', undefined, undefined, props('sipHash64(requests)'))).toEqual(
      {
        select: ['*', { as: { 'sipHash64(requests)': 'sipHash64(requests)' } }],
        group_by: undefined,
      },
    );
  });

  test('a non-bucketing body only extends a group_by it already has', () => {
    const rowLevel = mergeSeriesClauses('query', ['x'], undefined, props('lower(y)', ['lower(y)']));
    expect(rowLevel.group_by).toBeUndefined();
    const grouped = mergeSeriesClauses('query', ['x'], 'x', props('count()', ['lower(y)']));
    expect(grouped.group_by).toEqual(['x', 'lower(y)']);
  });

  test('bare props over a star select are left alone', () => {
    expect(mergeSeriesClauses('query', '*', undefined, props('requests', ['svc']))).toEqual({
      select: '*',
      group_by: undefined,
    });
  });
});

type EngineQueryFn = (query: QueryFragment, options?: QueryOptions) => Promise<Table>;

/**
 * A compiler env with a mock frame runtime, a timerange window, and the query
 * expressions the series source routes through — enough to compile
 * `@expr/changes` / `@expr/baseline` against every `from` kind without a
 * database.
 */
async function createSeriesEnv({
  viewTables = [],
  result,
}: {
  viewTables?: string[];
  /** The engine's canned result — one table, or a factory over the executed SQL. */
  result?: Table | ((sql: string) => Table);
}) {
  const { hooks, context } = await createCompilerEnv([
    '@expr/literal',
    '@expr/raw',
    '@expr/data_table',
    '@expr/query',
    '@expr/timeseries_query',
    '@expr/pipeline',
    '@expr/changes',
    '@expr/baseline',
  ]);

  const engineQuery = vi.fn<EngineQueryFn>(async (query) => {
    if (typeof result === 'function') {
      return result(toFragmentObject(query).sql);
    }
    return result ?? Table.fromDocuments([]);
  });
  const compileViewQuery = vi.fn(
    (node: QueryNode, _queryContext?: DBQueryContext): CompiledQuery => {
      return compileMockNode(node);
    },
  );
  const runtime = createMockFrameRuntime({
    view: parameterizedViewOf(
      new Map(viewTables.map((name) => [name, { table: name, scalars: new Map() }])),
    ),
    compileViewQuery,
    engine: { query: engineQuery },
  });
  context.set(FrameRuntimeContext, new BehaviorSubject(runtime));
  context.set(TimerangeContext, new BehaviorSubject({ start: 0, end: 6_000_000 }));
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));

  /** Compile one expression and await its first table. */
  async function run(expression: unknown): Promise<Table> {
    return firstValueFrom(compileExpression(expression));
  }

  /** Compile one expression, returning the live stream (for time-varying props). */
  function compileExpression(expression: unknown): Observable<Table> {
    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(expression as never, compilationContext);
    });
    return result$;
  }

  /** The SQL of the i-th executed query. */
  function executedSql(index = 0): string {
    const call = engineQuery.mock.calls[index];
    expect(call).toBeDefined();
    return toFragmentObject(call![0]).sql;
  }

  return { hooks, engineQuery, executedSql, run, compileExpression };
}

/** A canned bucketed result: a step at t=60 in the named value column. */
function bucketedResult(valueName: string, by?: Record<string, string>): Table {
  const rows: Record<string, unknown>[] = [];
  for (let t = 0; t < 100; t += 1) {
    rows.push({ [TIME_BUCKET]: t * 60_000, ...by, [valueName]: t < 60 ? 2 : 12 });
  }
  return Table.fromDocuments(rows);
}

/** The annotated rows of a passthrough result, reduced to their essentials. */
function changedRows(table: Table): Record<string, unknown>[] {
  return [...table]
    .filter((row) => row.kind !== null)
    .map((row) => ({ at: row[TIME_BUCKET], kind: row.kind }));
}

describe('series source', () => {
  test('a view-table `from` runs one implicit timeseries query', async () => {
    const env = await createSeriesEnv({
      viewTables: ['spans'],
      result: bucketedResult('count()', { ServiceName: 'web' }),
    });

    const result = await env.run({
      '@expr/changes': { from: 'spans', value: 'count()', by: ['ServiceName'] },
    });

    const sql = env.executedSql();
    expect(sql).toContain('AS `count()`');
    expect(sql).toContain('GROUP BY');
    expect(sql).toContain('ServiceName');
    expect(changedRows(result)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);
    expect(result.names).toContain('count()');

    env.hooks.dispose();
  });

  test('a computed prop over a resolved table wraps it in SELECT *', async () => {
    const source = bucketedResult('requests');
    const env = await createSeriesEnv({ result: bucketedResult(UNPLANNABLE_VALUE) });

    const result = await env.run({
      '@expr/changes': {
        from: { '@expr/literal': source },
        value: UNPLANNABLE_VALUE,
      },
    });

    const sql = env.executedSql();
    expect(sql).toContain('*');
    expect(sql).toContain(`AS \`${UNPLANNABLE_VALUE}\``);
    // The resolved table ships as an external table alongside the statement.
    expect(env.engineQuery.mock.calls[0]![1]?.data?.size).toBe(1);
    expect(changedRows(result)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);

    env.hooks.dispose();
  });

  test('bare props over a resolved table run no query at all', async () => {
    const env = await createSeriesEnv({});

    const result = await env.run({
      '@expr/changes': {
        from: { '@expr/literal': bucketedResult('requests') },
        value: 'requests',
      },
    });

    expect(env.engineQuery).not.toHaveBeenCalled();
    expect(changedRows(result)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);

    env.hooks.dispose();
  });

  test('a tagged `from` keeps its body and appends only what its select misses', async () => {
    const env = await createSeriesEnv({
      viewTables: ['spans'],
      result: bucketedResult('p95', { ServiceName: 'web' }),
    });

    const result = await env.run({
      '@expr/changes': {
        from: {
          timeseries_query: { from: 'spans', select: { as: { p95: 'quantile(0.95)(Duration)' } } },
        },
        value: 'p95',
        by: ['ServiceName'],
      },
    });

    const sql = env.executedSql();
    expect(sql).toContain('quantile(0.95)(Duration) AS p95');
    // `p95` is covered by the authored alias, so it is not selected twice.
    expect(sql).not.toContain(', p95 AS');
    expect(sql).toContain('ServiceName');
    expect(sql).toContain('GROUP BY');
    expect(changedRows(result)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);

    env.hooks.dispose();
  });

  test('expressible props resolve before anything runs', async () => {
    const env = await createSeriesEnv({});

    const result = await env.run({
      '@expr/changes': {
        from: { '@expr/literal': bucketedResult('requests') },
        value: { '@expr/literal': 'requests' },
        min_magnitude: { '@expr/literal': 0 },
      },
    });

    // The expression-valued props resolved to a bare column, so the table op
    // still runs without a query.
    expect(env.engineQuery).not.toHaveBeenCalled();
    expect(changedRows(result)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);

    env.hooks.dispose();
  });

  test('a prop resolving to a non-string is a named error', async () => {
    const env = await createSeriesEnv({});

    await expect(
      env.run({
        '@expr/changes': {
          from: { '@expr/literal': bucketedResult('requests') },
          value: { '@expr/literal': 42 },
        },
      }),
    ).rejects.toThrow('`value` must resolve to SQL text');

    env.hooks.dispose();
  });

  test('a knob expression changing over time re-annotates without re-querying', async () => {
    const env = await createSeriesEnv({
      viewTables: ['spans'],
      result: bucketedResult('count()'),
    });

    const minMagnitude = new BehaviorSubject<number>(99);
    const emissions: Table[] = [];
    const subscription = env
      .compileExpression({
        '@expr/changes': {
          from: 'spans',
          value: 'count()',
          min_magnitude: { '@expr/raw': minMagnitude },
        },
      })
      .subscribe((table) => emissions.push(table));

    await vi.waitFor(() => expect(emissions).toHaveLength(1));
    expect(changedRows(emissions[0]!)).toEqual([]);

    minMagnitude.next(0);
    await vi.waitFor(() => expect(emissions).toHaveLength(2));
    expect(changedRows(emissions[1]!)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);
    // The knob feeds only the detector, so the query ran once.
    expect(env.engineQuery).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('a value expression changing over time re-runs the query with the new select', async () => {
    const env = await createSeriesEnv({
      viewTables: ['spans'],
      result: (sql) => bucketedResult(sql.includes('count()/2') ? 'count()/2' : 'count()'),
    });

    const value = new BehaviorSubject<string>('count()');
    const emissions: Table[] = [];
    const subscription = env
      .compileExpression({
        '@expr/changes': { from: 'spans', value: { '@expr/raw': value } },
      })
      .subscribe((table) => emissions.push(table));

    await vi.waitFor(() => expect(emissions).toHaveLength(1));
    expect(emissions[0]!.names).toContain('count()');

    value.next('count()/2');
    await vi.waitFor(() => expect(emissions).toHaveLength(2));
    expect(emissions[1]!.names).toContain('count()/2');
    expect(changedRows(emissions[1]!)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);
    expect(env.engineQuery).toHaveBeenCalledTimes(2);
    expect(env.executedSql(1)).toContain('AS `count()/2`');

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('a value expression turning computed moves a table source onto the wrap query', async () => {
    const source = bucketedResult('requests');
    const env = await createSeriesEnv({ result: bucketedResult(UNPLANNABLE_VALUE) });

    const value = new BehaviorSubject<string>('requests');
    const emissions: Table[] = [];
    const subscription = env
      .compileExpression({
        '@expr/changes': { from: { '@expr/literal': source }, value: { '@expr/raw': value } },
      })
      .subscribe((table) => emissions.push(table));

    await vi.waitFor(() => expect(emissions).toHaveLength(1));
    expect(env.engineQuery).not.toHaveBeenCalled();

    value.next(UNPLANNABLE_VALUE);
    await vi.waitFor(() => expect(emissions).toHaveLength(2));
    expect(emissions[1]!.names).toContain(UNPLANNABLE_VALUE);
    expect(env.engineQuery).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('an upstream table re-emission re-annotates under the current props', async () => {
    const env = await createSeriesEnv({});

    const upstream = new BehaviorSubject<Table>(bucketedResult('requests'));
    const emissions: Table[] = [];
    const subscription = env
      .compileExpression({
        '@expr/changes': { from: { '@expr/raw': upstream }, value: 'requests' },
      })
      .subscribe((table) => emissions.push(table));

    await vi.waitFor(() => expect(emissions).toHaveLength(1));
    expect(changedRows(emissions[0]!)).toEqual([{ at: 60 * 60_000, kind: 'step' }]);

    const shifted: Record<string, unknown>[] = [];
    for (let t = 0; t < 100; t += 1) {
      shifted.push({ [TIME_BUCKET]: t * 60_000, requests: t < 30 ? 2 : 12 });
    }
    upstream.next(Table.fromDocuments(shifted));
    await vi.waitFor(() => expect(emissions).toHaveLength(2));
    expect(changedRows(emissions[1]!)).toEqual([{ at: 30 * 60_000, kind: 'step' }]);
    expect(env.engineQuery).not.toHaveBeenCalled();

    subscription.unsubscribe();
    env.hooks.dispose();
  });

  test('@expr/baseline shares the source plumbing', async () => {
    const env = await createSeriesEnv({
      viewTables: ['spans'],
      result: bucketedResult('avg(Duration)'),
    });

    const result = await env.run({
      '@expr/baseline': {
        from: 'spans',
        value: 'avg(Duration)',
        model: { level: {} },
        band: { '@expr/literal': 1 },
      },
    });

    expect(env.executedSql()).toContain('AS `avg(Duration)`');
    expect(result.names).toContain('expected');
    expect(result.names).toContain('band_low');
    const expected = [...result].map((row) => row.expected);
    expect(new Set(expected).size).toBe(1);

    env.hooks.dispose();
  });
});
