import { describe, expect, test, vi } from 'vitest';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { QueryFragment, QueryObject } from '@noemata/sql/query_fragment.ts';
import { q, type QueryNode, type QueryTableNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBQueryContext } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';

type CompileViewQueryFn = (query: QueryNode, context?: DBQueryContext) => CompiledQuery;
type EngineQueryFn = (query: QueryFragment, options?: QueryOptions) => Promise<Table>;

const WINDOW: AbsoluteTimerange = {
  start: 1_000_000,
  end: 2_000_000,
  comparison: { value: -1_000, unit: 'seconds' },
};

/**
 * Tags each compiled query by the grain and window its `DBQueryContext`
 * describes, so the engine stub can answer each sub-query differently and
 * the assertions can talk about "the shifted series" rather than call order.
 */
function taggedRuntime(tables: Record<string, Table>) {
  const contexts: string[] = [];
  const compileViewQuery = vi.fn<CompileViewQueryFn>((query, context) => {
    const tag = `${context?.resolution ? 'series' : 'window'}${context?.transform ? ':bg' : ''}`;
    contexts.push(tag);
    // The tag rides as a bound parameter the engine stub reads back.
    return {
      node: q.uncached.select({
        items: [q.uncached.selectStar()],
        from: query as QueryTableNode,
        where: q.uncached.binary(
          q.uncached.param('tag', tag, 'string'),
          { equal: {} },
          q.uncached.param('tag', tag, 'string'),
        ),
      }),
      parameters: {},
      interning: q.process,
      resources: [],
    };
  });
  const engineQuery = vi.fn<EngineQueryFn>(async (query) => {
    const bound = typeof query === 'string' ? undefined : (query as QueryObject).parameters?.tag;
    const tag = typeof bound === 'string' ? bound : 'window';
    return tables[tag] ?? Table.fromArrays({ v: [0] });
  });
  return {
    contexts,
    compileViewQuery,
    runtime: createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } }),
  };
}

async function renderPaired(
  input: Record<string, unknown>,
  tables: Record<string, Table>,
  window: AbsoluteTimerange = WINDOW,
): Promise<string[]> {
  const { contexts, runtime } = taggedRuntime(tables);
  const engine = await createTestEngine(undefined, undefined, undefined, runtime);

  await renderAndSettle(engine, {
    '@block/context': {
      extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': window } },
      block: {
        '@block/context': {
          extend: { paired: { '@expr/paired_query': input } },
          block: {
            '@block/table': {
              from: 'paired',
              id: 'paired_table',
            },
          },
        },
      },
    },
  });

  engine.dispose();
  return contexts;
}

describe('@expr/paired_query', () => {
  test('a same-window background costs no extra query', async () => {
    const contexts = await renderPaired(
      {
        from: 'traces',
        select: { Errors: "countIf(Status = 'Error')" },
        resolution: 'low',
        background: { select: { Errors: 'count()' } },
      },
      {
        series: Table.fromArrays({ Errors: [1, 2], Errors__background: [4, 6] }),
      },
    );

    // One window, so no shifted context is ever compiled. (`contexts` also
    // sees the wrapping table block's own count/slice queries, so assert on
    // the shifted ones rather than the whole set.)
    expect(contexts.filter((tag) => tag.endsWith(':bg'))).toEqual([]);
    expect(contexts).toContain('series');
  });

  test('a shifted background over a bucketed query compiles a twin per grain', async () => {
    const contexts = await renderPaired(
      {
        from: 'traces',
        select: { Latency: 'quantile(0.95)(Duration)' },
        resolution: 'low',
        background: { timerange: { transform: { shift: 'previous_period' } } },
      },
      {
        series: Table.fromArrays({ Latency: [90, 110] }),
        'series:bg': Table.fromArrays({ Latency: [70, 90] }),
        window: Table.fromArrays({ Latency: [100] }),
        'window:bg': Table.fromArrays({ Latency: [80] }),
      },
    );

    // Bucketed ⇒ both grains, each with its own shifted twin: 1 body × 2 grains
    // × 2 windows = 4 queries, so two of them carry the transform.
    expect(contexts.filter((tag) => tag.endsWith(':bg'))).toEqual(['series:bg', 'window:bg']);
  });

  test('a `previous_period` background runs no query when the timerange has no comparison', async () => {
    const contexts = await renderPaired(
      {
        from: 'traces',
        select: { Latency: 'quantile(0.95)(Duration)' },
        resolution: 'low',
        background: { timerange: { transform: { shift: 'previous_period' } } },
      },
      {
        series: Table.fromArrays({ Latency: [90, 110] }),
        window: Table.fromArrays({ Latency: [100] }),
      },
      { start: WINDOW.start, end: WINDOW.end },
    );

    expect(contexts.filter((tag) => tag.endsWith(':bg'))).toEqual([]);
  });
});
