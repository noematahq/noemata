import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, type Observable } from 'rxjs';
import { tableFromArrays } from '@uwdata/flechette';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBQueryContext, FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { Context } from '../../../runtime/context/context.ts';
import { BlockRuntimeZone } from '../../../runtime/zone/zone.ts';
import { Hooks } from '../../../runtime/hooks/hooks.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import {
  TimerangeContext,
  createTimerangeEvaluation,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import { createExpressionRegistry } from '../../../registry/create_expression_registry.ts';
import {
  createMockFrameRuntime,
  compileMockNodeForDatabase,
} from '../../testing/create_mock_db_runtime.ts';
import { useQuery } from './use_query.ts';

/**
 * An engine that returns one stable `Table` instance per distinct SQL — what
 * the real `QueryCache` does when it serves a hit or joins an in-flight call.
 * Instance identity is the point of these tests, so a mock that minted a fresh
 * table per call would hide the behaviour under test.
 */
async function createTestEnv() {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });

  const externalTablesPerCall: (Map<string, Table> | undefined)[] = [];
  const resultBySql = new Map<string, Table>();
  const engineQuery = vi.fn(async (query: QueryFragment, options?: QueryOptions) => {
    externalTablesPerCall.push(options?.data);
    const sql = typeof query === 'string' ? query : query.sql;
    let result = resultBySql.get(sql);
    if (result === undefined) {
      result = Table.fromArrow(tableFromArrays({ x: [1] }));
      resultBySql.set(sql, result);
    }
    return result;
  });

  const frameRuntime = createMockFrameRuntime({
    engine: { query: engineQuery },
    // The subject is the upload to the engine, so the compile keeps the
    // query off the in-memory fast path.
    compileViewQuery: vi.fn((query: QueryNode, _context?: DBQueryContext): CompiledQuery =>
      compileMockNodeForDatabase(query),
    ),
  });

  const registry = createExpressionRegistry();
  await Promise.all(
    ['@expr/literal', '@expr/query', '@expr/case', '@expr/get'].map((t) => registry.get(t)),
  );
  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
  // The engine root seeds this; these envs build a bare `Context`.
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));

  return { context, hooks, externalTablesPerCall };
}

/** The single external table each query carried, for the calls that had one. */
function uploadedTables(calls: (Map<string, Table> | undefined)[]): Table[] {
  return calls
    .filter((data): data is Map<string, Table> => data !== undefined && data.size > 0)
    .map((data) => [...data.values()][0]!);
}

describe('external-table identity', () => {
  test('a re-emission that changes nothing uploads the same Table instance', async () => {
    // `externalTableToken` keys the ClickHouse query cache on the `Table`
    // instance, so an inner query whose result is unchanged must reach the
    // outer query as the *same* instance — otherwise every re-emission
    // re-uploads identical rows under a fresh key and can never hit the cache.
    // The system-column stage is what threatens this: it allocates, and a
    // timerange in scope (i.e. any real dashboard) makes it do so.
    const { context, hooks, externalTablesPerCall } = await createTestEnv();
    context.set(TimerangeContext, new BehaviorSubject({ start: 1000, end: 2000 }));

    // Both branches resolve to the same limit, so the outer query is byte-for
    // -byte identical across the switch — only the emission is new.
    const breakdown = new BehaviorSubject<unknown>('a');
    context.set('breakdown', breakdown);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          from: { '@expr/query': { from: 'inner', select: 'x' } },
          select: 'x',
          limit: {
            '@expr/case': {
              lookup: { from: { '@expr/get': 'breakdown' }, cases: { a: 10, b: 10 } },
            },
          },
        },
        hooks.context,
      );
    });

    const sub = result$.subscribe();
    await vi.waitFor(() => expect(uploadedTables(externalTablesPerCall).length).toBe(1));
    breakdown.next('b');
    await vi.waitFor(() => expect(uploadedTables(externalTablesPerCall).length).toBe(2));

    const uploaded = uploadedTables(externalTablesPerCall);
    expect(new Set(uploaded).size).toBe(1);

    sub.unsubscribe();
    hooks.dispose();
  });
});
