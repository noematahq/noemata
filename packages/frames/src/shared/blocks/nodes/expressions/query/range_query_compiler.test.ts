import { describe, expect, test, vi } from 'vitest';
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

describe('@expr/range_query', () => {
  test('passes timerange from context to queryContext', async () => {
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
              result: { '@expr/range_query': 'SELECT avg(Duration) FROM spans' },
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
          result: { '@expr/range_query': 'SELECT 1' },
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

  test('accepts object form with sql field', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 500, end: 1500 } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/range_query': { sql: 'SELECT count(*) FROM events' },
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
    const frag = toFragmentObject(query);
    expect(frag.sql).toContain('SELECT count() FROM events');

    engine.dispose();
  });
});
