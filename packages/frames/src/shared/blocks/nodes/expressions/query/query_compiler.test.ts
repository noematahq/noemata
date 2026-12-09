import { describe, expect, test, vi } from 'vitest';
import { tableFromArrays } from '@uwdata/flechette';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { levelContext, type QueryNode } from '@noemata/sql/query_node.ts';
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

describe('@expr/query', () => {
  test('a page shows an unknown expression in from as the error of its block', async () => {
    const { compileViewQuery, engineQuery } = makeSpies(Table.fromArrays({ x: [1] }));
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: { result: { '@expr/query': { from: { '@expr/unknown': null }, select: 'x' } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{result}}' } } },
      },
    });

    const errors: string[] = [];
    for (
      let current: unknown = engine.buildSnapshot().root?.error;
      current instanceof Error;
      current = current.cause
    ) {
      errors.push(current.name);
    }
    expect({ errors, executions: engineQuery.mock.calls.length }).toEqual({
      errors: ['Error', 'ExpressionError', 'RegistryTypeNotRegisteredError'],
      executions: 0,
    });
    engine.dispose();
  });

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
              result: { '@expr/query': 'SELECT avg(Duration) FROM spans' },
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

  test('runs without a timerange when TimerangeContext is not set', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/query': 'SELECT 1' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(compileViewQuery).toHaveBeenCalled();
    const [, ctx] = compileViewQuery.mock.calls[0]!;
    expect(ctx?.timerange).toBeUndefined();

    engine.dispose();
  });

  test('forwards resolution when no TimerangeContext is set', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/query': { sql: 'SELECT 1', resolution: 'high' },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(compileViewQuery).toHaveBeenCalled();
    const [, ctx] = compileViewQuery.mock.calls[0]!;
    expect(ctx?.timerange).toBeUndefined();
    expect(ctx?.resolution).toBe('high');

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
                '@expr/query': { sql: 'SELECT count(*) FROM events' },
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

  test('inlines a nested @expr/query in from: (parenthesised) end-to-end', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/query': {
              from: {
                query: { from: 'spans', select: 'ServiceName' },
              },
              select: 'ServiceName',
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledOnce();
    const sql = toFragmentObject(engineQuery.mock.calls[0]![0]).sql;
    expect(sql).toMatch(/FROM \(SELECT ServiceName FROM spans\)/);

    engine.dispose();
  });

  test('inlines a nested @expr/query in with.cte end-to-end', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/query': {
              with: {
                recent: {
                  cte: {
                    query: { from: 'spans', where: 'Timestamp > now() - 60' },
                  },
                },
              },
              from: 'recent',
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledOnce();
    const sql = toFragmentObject(engineQuery.mock.calls[0]![0]).sql;
    expect(sql).toContain('recent AS (');
    expect(sql).toContain('FROM spans WHERE Timestamp > now() - 60');
    expect(sql).toContain('FROM recent');

    engine.dispose();
  });

  test('per-level timerange: nested child carries its own timerange', async () => {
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
                '@expr/query': {
                  from: {
                    unbound_query: {
                      sql: 'SELECT 1 AS x',
                      timerange: { start: 100, end: 200 },
                    },
                  },
                  select: 'x',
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

    // One compile under the outer context; the child level carries its own.
    expect(compileViewQuery).toHaveBeenCalledTimes(1);
    const [bound, context] = compileViewQuery.mock.calls[0]!;
    expect(context).toMatchObject({ timerange: { start: 1000, end: 2000 } });
    const node = invocationRoot(bound);
    const child = node.kind === 'select' ? node.body.from : undefined;
    expect(child !== undefined && levelContext(child)).toMatchObject({
      timerange: { start: 100, end: 200 },
    });

    engine.dispose();
  });
});
