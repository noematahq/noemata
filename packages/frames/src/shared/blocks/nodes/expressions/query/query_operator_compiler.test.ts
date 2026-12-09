import { tableFromArrays } from '@uwdata/flechette';
import { describe, expect, test, vi } from 'vitest';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import type {
  Expression,
  ExpressionOperator,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBQueryContext } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import {
  createMockFrameRuntime,
  compileMockNodeForDatabase,
} from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

/**
 * The same step written for every query tag. The three context-bound tags read
 * the ambient `TimerangeContext`; `@expr/unbound_query` ignores it, and the
 * block seeds one regardless so one table drives all four.
 */
const OPERATOR_STEPS = [
  ['@expr/query', { '@expr/query': { select: 'id' } }],
  ['@expr/range_query', { '@expr/range_query': { select: 'id' } }],
  ['@expr/timeseries_query', { '@expr/timeseries_query': { select: 'id' } }],
  ['@expr/unbound_query', { '@expr/unbound_query': { select: 'id' } }],
] as const satisfies readonly (readonly [string, ExpressionOperator])[];

type EngineCall = { fragment: QueryFragment; options?: QueryOptions };

function makeEngine(result: Table) {
  const calls: EngineCall[] = [];
  // The subject is what reaches the engine, so the compile keeps the query
  // off the in-memory fast path.
  const compileViewQuery = vi.fn((query: QueryNode, _context?: DBQueryContext): CompiledQuery =>
    compileMockNodeForDatabase(query),
  );
  const engineQuery = vi.fn(async (fragment: QueryFragment, options?: QueryOptions) => {
    calls.push({ fragment, options });
    return result;
  });
  return { calls, compileViewQuery, engineQuery };
}

/** Renders `expression` under a timerange and returns what reached the engine. */
async function runExpression(expression: Expression): Promise<EngineCall[]> {
  const result = Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) }));
  const { calls, compileViewQuery, engineQuery } = makeEngine(result);
  const db = createMockFrameRuntime({ compileViewQuery, engine: { query: engineQuery } });
  const engine = await createTestEngine(undefined, undefined, undefined, db);

  await renderAndSettle(engine, {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
      },
      block: {
        '@block/context': {
          extend: { result: expression },
          block: { '@block/text': { text: { '@expr/handlebars': '{{result}}' } } },
        },
      },
    },
  });

  engine.dispose();
  return calls;
}

describe('query operators', () => {
  test.each(OPERATOR_STEPS)(
    '%s binds the piped table as its driving relation',
    async (_tag, step) => {
      const rows = Table.fromDocuments([{ id: 1 }, { id: 2 }]);

      const calls = await runExpression({
        '@expr/pipeline': [{ '@expr/literal': rows }, step],
      });

      const call = calls.at(-1);
      expect(call).toBeDefined();
      expect(toFragmentObject(call!.fragment).sql).toMatch(/__inline_from/);
      expect(call!.options?.data?.get('__inline_from')).toBe(rows);
    },
  );

  test('an order_by/limit step stays a SELECT * over the piped table', async () => {
    const rows = Table.fromDocuments([{ id: 2 }, { id: 1 }]);

    const calls = await runExpression({
      '@expr/pipeline': [
        { '@expr/literal': rows },
        { '@expr/unbound_query': { order_by: { by: { id: 'DESC' } }, limit: 1 } },
      ],
    });

    const sql = toFragmentObject(calls.at(-1)!.fragment).sql;
    expect(sql).toMatch(/SELECT\s+\*/i);
    expect(sql).toMatch(/LIMIT/i);
  });

  test('a query operator reads a column of the piped table in its where', async () => {
    const rows = Table.fromDocuments([{ id: 1 }, { id: 2 }]);

    const calls = await runExpression({
      '@expr/pipeline': [
        { '@expr/literal': rows },
        { '@expr/query': { select: 'id', where: 'id > 1' } },
      ],
    });

    expect(toFragmentObject(calls.at(-1)!.fragment).sql).toMatch(/id > 1/);
  });
});
