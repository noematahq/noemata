import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { tableFromArrays } from '@uwdata/flechette';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBQueryContext } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createMockFrameRuntime, compileMockNode } from '../../testing/create_mock_db_runtime.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';

type CompileViewQueryFn = (query: QueryNode, context?: DBQueryContext) => CompiledQuery;
type EngineQueryFn = (query: QueryFragment, options?: QueryOptions) => Promise<Table>;

function makeSpies(resultTable: Table) {
  const compileViewQuery = vi.fn<CompileViewQueryFn>((query) => {
    return compileMockNode(query);
  });
  const engineQuery = vi.fn<EngineQueryFn>(async () => resultTable);
  return { compileViewQuery, engineQuery };
}

describe('@expr/timeseries_query', () => {
  test('passes resolution and timerange to queryContext', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/timeseries_query': {
                  sql: 'SELECT _time_bucket, avg(Duration) FROM spans GROUP BY _time_bucket',
                  resolution: 'high',
                },
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    expect(compileViewQuery).toHaveBeenCalled();
    const [, ctx] = compileViewQuery.mock.calls[0]!;
    expect(ctx?.timerange).toEqual({ start: 1000, end: 2000 });
    expect(ctx?.resolution).toBe('high');

    engine.dispose();
  });

  test('throws when TimerangeContext is not set', async () => {
    const errors: unknown[] = [];
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, (err) => errors.push(err), db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/timeseries_query': 'SELECT 1' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(engineQuery).not.toHaveBeenCalled();
    expect(errors.length).toBeGreaterThan(0);
    const cause = (errors[0] as Error).cause;
    expect(String(cause)).toContain('TimerangeContext');

    engine.dispose();
  });

  test('structured input prepends _time_bucket to select and group_by', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/timeseries_query': {
                  from: 'spans',
                  select: [{ as: { ApiErrors: 'countIf(IsApiError)' } }],
                  group_by: 'Model',
                },
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledOnce();
    const [query] = engineQuery.mock.calls[0]!;
    const sql = toFragmentObject(query).sql;

    expect(sql).toMatch(/SELECT _time_bucket,/);
    expect(sql).toMatch(/GROUP BY[^O]*_time_bucket[^O]*Model/);

    engine.dispose();
  });

  test('structured input does not duplicate _time_bucket when already present', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/timeseries_query': {
                  from: 'spans',
                  select: ['_time_bucket', { as: { Avg: 'avg(Duration)' } }],
                  group_by: '_time_bucket',
                },
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledOnce();
    const [query] = engineQuery.mock.calls[0]!;
    const sql = toFragmentObject(query).sql;

    // _time_bucket appears once each in SELECT, GROUP BY, and ORDER BY — not duplicated
    const matches = sql.match(/_time_bucket/g) ?? [];
    expect(matches).toHaveLength(3);

    engine.dispose();
  });

  test('raw SQL input is not rewritten', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: { '@expr/timeseries_query': 'SELECT avg(Duration) FROM spans' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledOnce();
    const [query] = engineQuery.mock.calls[0]!;
    const sql = toFragmentObject(query).sql;

    expect(sql).toBe('SELECT avg(Duration) FROM spans');

    engine.dispose();
  });

  test('defaults resolution to high when not specified', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: { '@expr/timeseries_query': 'SELECT 1' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    expect(compileViewQuery).toHaveBeenCalled();
    const [, ctx] = compileViewQuery.mock.calls[0]!;
    expect(ctx?.resolution).toBe('high');
    expect(ctx?.timerange).toEqual({ start: 1000, end: 2000 });

    engine.dispose();
  });

  test('breakdown switcher: a context-state change re-queries with the new @expr/case branch', async () => {
    // The panel-aside switcher idiom, end to end through the engine: an
    // `@expr/case` in the expressible `select` discriminating on a context key
    // a control writes. Previously the case resolved its discriminant into the
    // compile cycle, so the new branch needed a re-compile that the query's
    // memoized value-expression scope skipped — the breakdown only appeared
    // after a full page refresh.
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    engine.getRootContext().set('breakdown', new BehaviorSubject('model'));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/timeseries_query': {
                  from: 'spans',
                  select: {
                    '@expr/case': {
                      lookup: {
                        from: { '@expr/get': 'breakdown' },
                        cases: {
                          model: [{ as: { Cost: 'sum(Cost)' } }, { as: { Key: 'Model' } }],
                          provider: [{ as: { Cost: 'sum(Cost)' } }, { as: { Key: 'Provider' } }],
                        },
                      },
                    },
                  },
                  group_by: 'Key',
                },
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    const sqls = () => engineQuery.mock.calls.map(([query]) => toFragmentObject(query).sql);
    expect(sqls().at(-1)).toContain('Model');

    engine.getRootContext().setBindingValue('breakdown', 'provider');
    await engine.waitUntilSettled();

    expect(sqls().at(-1)).toContain('Provider');

    // Re-selecting the branch already showing (clicking the active segment
    // writes the same value) must not tear down and re-run its query.
    const beforeRewrite = sqls().length;
    engine.getRootContext().setBindingValue('breakdown', 'provider');
    await engine.waitUntilSettled();
    expect(sqls().length).toBe(beforeRewrite);

    engine.dispose();
  });

  test('an unselected @expr/case branch never executes its query', async () => {
    // The safety argument for pre-compiling every branch: compiling is lazy, so
    // only the selected branch is ever subscribed.
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    engine.getRootContext().set('which', new BehaviorSubject('a'));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/case': {
                  lookup: {
                    from: { '@expr/get': 'which' },
                    cases: {
                      a: { '@expr/timeseries_query': 'SELECT 1 AS branch_a' },
                      b: { '@expr/timeseries_query': 'SELECT 1 AS branch_b' },
                    },
                  },
                },
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    });

    const executed = engineQuery.mock.calls.map(([query]) => toFragmentObject(query).sql);
    expect(executed).toEqual(['SELECT 1 AS branch_a']);

    engine.dispose();
  });
});
