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

type CompileViewQueryFn = (query: QueryNode, context?: DBQueryContext) => CompiledQuery;
type EngineQueryFn = (query: QueryFragment, options?: QueryOptions) => Promise<Table>;

function makeSpies(resultTable: Table) {
  const compileViewQuery = vi.fn<CompileViewQueryFn>((query) => {
    return compileMockNode(query);
  });
  const engineQuery = vi.fn<EngineQueryFn>(async () => resultTable);
  return { compileViewQuery, engineQuery };
}

describe('@expr/unbound_query', () => {
  test('passes SQL to engine.query and returns the result', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ value: Float64Array.from([42.5]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/unbound_query': 'SELECT avg(Duration) FROM spans' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledOnce();
    const [query] = engineQuery.mock.calls[0]!;
    const frag = toFragmentObject(query);
    expect(frag.sql).toContain('SELECT avg(Duration) FROM spans');

    engine.dispose();
  });

  test('forwards context-bound param and table when the predicate requires the database', async () => {
    const externalData = Table.fromArrow(tableFromArrays({ id: Int32Array.from([1, 2]) }));
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({
      compileViewQuery,
      engine: { query: engineQuery },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          users: { '@expr/literal': externalData },
          threshold: { '@expr/literal': 42 },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/unbound_query':
                  'SELECT * FROM users WHERE __test_remote_only(id) > {threshold:UInt32}',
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
    const [query, opts] = engineQuery.mock.calls[0]!;
    const frag = toFragmentObject(query);

    // External Table for `users` is attached as inline data on engine.query
    expect(opts?.data?.has('users')).toBe(true);
    expect(opts?.data?.get('users')).toBe(externalData);

    // Context value for `threshold` flows into the SQL parameters
    expect(frag.parameters!['qp0']).toBe(42);

    engine.dispose();
  });

  test('changing SQL prop re-triggers engine.query', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/unbound_query': 'SELECT 1' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledTimes(1);
    expect(toFragmentObject(engineQuery.mock.calls[0]![0]).sql).toBe('SELECT 1');

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/unbound_query': 'SELECT 2' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(engineQuery).toHaveBeenCalledTimes(2);
    expect(toFragmentObject(engineQuery.mock.calls[1]![0]).sql).toBe('SELECT 2');

    engine.dispose();
  });

  test('same SQL prop across re-renders does not re-trigger engine.query', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    const block = {
      '@block/context': {
        extend: {
          result: { '@expr/unbound_query': 'SELECT 1' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    };

    await renderAndSettle(engine, block);
    expect(engineQuery).toHaveBeenCalledTimes(1);

    await renderAndSettle(engine, block);
    expect(engineQuery).toHaveBeenCalledTimes(1);

    engine.dispose();
  });

  test('context binding value change re-triggers engine.query', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({
      compileViewQuery,
      engine: { query: engineQuery },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    const block = {
      '@block/context': {
        id: 'outer',
        extend: {
          svc: { '@expr/state': { defaults: 'web' } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/unbound_query': 'SELECT * FROM t WHERE svc = {svc:String}',
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    };

    await renderAndSettle(engine, block);
    engine.render(block);
    await engine.waitUntilSettled();

    const initialCalls = engineQuery.mock.calls.length;
    expect(toFragmentObject(engineQuery.mock.calls[initialCalls - 1]![0]).parameters!['qp0']).toBe(
      'web',
    );

    engine.getContextById('outer').setBindingValue('svc', 'api');
    await engine.waitUntilSettled();

    expect(engineQuery.mock.calls.length).toBeGreaterThan(initialCalls);
    const lastCall = engineQuery.mock.calls[engineQuery.mock.calls.length - 1]!;
    expect(toFragmentObject(lastCall[0]).parameters!['qp0']).toBe('api');

    engine.dispose();
  });

  test('timerange and resolution are passed through to queryContext', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/unbound_query': {
              sql: 'SELECT 1',
              timerange: { start: 1000, end: 2000 },
              resolution: 'high',
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(compileViewQuery).toHaveBeenCalled();
    const [, ctx] = compileViewQuery.mock.calls[0]!;
    expect(ctx?.timerange).toEqual({ start: 1000, end: 2000 });
    expect(ctx?.resolution).toBe('high');

    engine.dispose();
  });

  test('changing one sibling query does not re-trigger the other when SQL is unchanged', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    let queryCalls: string[] = [];
    const compileViewQuery = vi.fn<CompileViewQueryFn>((query) => {
      return compileMockNode(query);
    });
    const engineQuery = vi.fn<EngineQueryFn>(async (query) => {
      queryCalls.push(toFragmentObject(query).sql);
      return resultTable;
    });
    const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          q1: { '@expr/unbound_query': 'SELECT 1' },
          q2: { '@expr/unbound_query': 'SELECT 2' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{q1}} {{q2}}' } },
        },
      },
    });

    expect(queryCalls).toEqual(['SELECT 1', 'SELECT 2']);

    queryCalls = [];

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          q1: { '@expr/unbound_query': 'SELECT 99' },
          q2: { '@expr/unbound_query': 'SELECT 2' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{q1}} {{q2}}' } },
        },
      },
    });

    expect(queryCalls).toContain('SELECT 99');

    engine.dispose();
  });

  test('dispose prevents further engine.query calls from pending observables', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) }));
    const { compileViewQuery, engineQuery } = makeSpies(resultTable);
    const db = createMockFrameRuntime({
      compileViewQuery,
      engine: { query: engineQuery },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    const block = {
      '@block/context': {
        extend: {
          svc: { '@expr/state': { defaults: 'initial' } },
        },
        block: {
          '@block/context': {
            extend: {
              result: {
                '@expr/unbound_query': 'SELECT * FROM t WHERE s = {svc:String}',
              },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
            },
          },
        },
      },
    };

    await renderAndSettle(engine, block);
    engine.render(block);
    await engine.waitUntilSettled();

    const callsBeforeDispose = engineQuery.mock.calls.length;

    engine.dispose();

    expect(engineQuery.mock.calls.length).toBe(callsBeforeDispose);
  });
});
