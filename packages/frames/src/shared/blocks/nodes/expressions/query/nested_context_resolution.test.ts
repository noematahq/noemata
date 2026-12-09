import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { tableFromArrays } from '@uwdata/flechette';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBQueryContext, FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { Context } from '../../../runtime/context/context.ts';
import { BlockRuntimeZone } from '../../../runtime/zone/zone.ts';
import { Hooks } from '../../../runtime/hooks/hooks.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import {
  createTimerangeEvaluation,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { createExpressionRegistry } from '../../../registry/create_expression_registry.ts';
import {
  createMockFrameRuntime,
  compileMockNodeForDatabase,
} from '../../testing/create_mock_db_runtime.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import { useQuery } from './use_query.ts';

interface Captured {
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

/**
 * `extract_sql_references` uses the engine's parser to walk the
 * final SQL, so resolution tests need a real parser hooked up.
 */
function createTestEnv(routeParams: Record<string, string> = {}) {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });

  const captured: Captured[] = [];
  const compileViewQuery = vi.fn((query: QueryNode, _context?: DBQueryContext): CompiledQuery => {
    // Compile the query for database execution.
    return compileMockNodeForDatabase(query);
  });

  const engineQuery = vi.fn(async (query: QueryFragment, options?: QueryOptions) => {
    captured.push({ fragment: query, options });
    return makeTable();
  });

  // The route values stand in for a routed frame (e.g. `sessions/{SessionId}`).
  const frameRuntime = createMockFrameRuntime({
    engine: { query: engineQuery },
    compileViewQuery,
    view: parameterizedViewOf({}),
    routeParams,
  });

  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(ExpressionRegistryContext, new BehaviorSubject(createExpressionRegistry()));
  // The engine root seeds this; these envs build a bare `Context`.
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));

  return { context, hooks, captured };
}

async function run<T extends Parameters<typeof useQuery>[0]>(
  hooks: Hooks,
  type: T,
  input: Parameters<typeof useQuery>[1],
): Promise<Captured> {
  let result$!: Observable<Table>;
  hooks.cycle(() => {
    result$ = useQuery(type, input, hooks.context);
  });
  await firstValueFrom(result$);
  // The mock pushes synchronously inside `engineQuery`; firstValueFrom waits.
  return result$ as never;
}

function lastCall(captured: Captured[]): Captured {
  const c = captured.at(-1);
  if (!c) {
    throw new Error('engine.query was not called');
  }
  return c;
}

describe('context resolution under nested expressions', () => {
  test('context param referenced only from inside a nested child resolves', async () => {
    const { context, hooks, captured } = createTestEnv();
    context.set('maxRows', new BehaviorSubject<unknown>(42));

    await run(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: 'SELECT * FROM t WHERE n < {maxRows:UInt32}',
      },
      select: 'n',
    });

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 42 });

    hooks.dispose();
  });

  test('context Table referenced only from inside a nested child resolves into data', async () => {
    const { context, hooks, captured } = createTestEnv();
    const events = makeTable([{ id: 1 }, { id: 2 }]);
    context.set('events', new BehaviorSubject<unknown>(events));

    await run(hooks, '@expr/unbound_query', {
      from: { unbound_query: 'SELECT id FROM events' },
      select: 'id',
    });

    const data = lastCall(captured).options?.data ?? new Map();
    expect(data.get('events')).toBe(events);

    hooks.dispose();
  });

  test('child pre-bound parameter passes through when context does NOT bind the same name', async () => {
    const { hooks, captured } = createTestEnv();

    await run(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          sql: 'SELECT count() WHERE x = {maxRows:Int}',
          parameters: { maxRows: 100 },
        },
      },
      select: 'count()',
    });

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 100 });

    hooks.dispose();
  });

  test('a nested child keeps the value it pre-binds when a context entry has the same name', async () => {
    const { context, hooks, captured } = createTestEnv();
    context.set('maxRows', new BehaviorSubject<unknown>(999));

    await run(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          sql: 'SELECT count() WHERE x = {maxRows:Int}',
          parameters: { maxRows: 100 },
        },
      },
      select: 'count()',
    });

    // The pre-bound value takes a position of the statement, so its
    // placeholder has no name that a context entry can bind.
    const fragment = toFragmentObject(lastCall(captured).fragment);
    expect(fragment.sql).toContain('x = {qp0:Int}');
    expect(fragment.parameters).toEqual({ qp0: 100 });

    hooks.dispose();
  });

  test('binds a pre-bound parameter beside an equal-valued context entry', async () => {
    // A frame route param reaches a view query via two channels: the runtime
    // pre-binds it in the auto-WHERE and it is also seeded into context.
    const { context, hooks, captured } = createTestEnv();
    context.set('maxRows', new BehaviorSubject<unknown>(100));

    await run(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          sql: 'SELECT count() WHERE x = {maxRows:Int}',
          parameters: { maxRows: 100 },
        },
      },
      select: 'count()',
    });

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 100 });

    hooks.dispose();
  });

  test('a pre-bound route param transiently disagreeing with its seeded context entry does not throw', async () => {
    // A routed frame's param (e.g. `sessions/{SessionId}`) reaches a query via
    // two channels — the runtime auto-WHERE pre-bind and the seeded context
    // entry. Switching the frame a drawer shows re-resolves both, and a
    // `combineLatest` glitch can surface the new pre-bound value alongside the
    // still-stale context value for one render. Because `SessionId` is a route
    // param of the runtime, the pre-bind wins and the stale context value is
    // ignored rather than tripping the conflict guard.
    const { context, hooks, captured } = createTestEnv({ SessionId: 'session-new' });
    context.set('SessionId', new BehaviorSubject<unknown>('session-old'));

    await run(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          sql: 'SELECT count() WHERE SessionId = {SessionId:String}',
          parameters: { SessionId: 'session-new' },
        },
      },
      select: 'count()',
    });

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 'session-new' });

    hooks.dispose();
  });

  test('sibling children with the same pre-bound param name and different values bind separately', async () => {
    const { hooks, captured } = createTestEnv();

    await run(hooks, '@expr/unbound_query', {
      with: {
        a: {
          cte: {
            unbound_query: {
              sql: 'SELECT {n:Int} AS v',
              parameters: { n: 1 },
            },
          },
        },
        b: {
          cte: {
            unbound_query: {
              sql: 'SELECT {n:Int} AS v',
              parameters: { n: 2 },
            },
          },
        },
      },
      from: 'a',
      select: 'v',
    });

    const fragment = toFragmentObject(lastCall(captured).fragment);
    const params = fragment.parameters ?? {};
    // Each value takes a position of its own, and its placeholder the name of that position.
    expect(params).toEqual({ qp0: 1, qp1: 2 });
    expect(fragment.sql).toMatch(/\{qp0:Int\}.*\{qp1:Int\}/);

    hooks.dispose();
  });

  test('parent SQL and child SQL referencing the same context param both resolve to the context value', async () => {
    const { context, hooks, captured } = createTestEnv();
    context.set('svc', new BehaviorSubject<unknown>('checkout'));

    await run(hooks, '@expr/unbound_query', {
      from: { unbound_query: 'SELECT * FROM spans WHERE service = {svc:String}' },
      where: 'service = {svc:String}',
      select: 'count()',
    });

    const fragment = toFragmentObject(lastCall(captured).fragment);
    expect(fragment.parameters).toMatchObject({ qp0: 'checkout' });
    // The same placeholder appears in both nesting levels and binds to
    // the single context value.
    expect((fragment.sql.match(/\{qp0:String\}/g) ?? []).length).toBe(2);

    hooks.dispose();
  });

  test('context param referenced from inside a CTE body resolves', async () => {
    const { context, hooks, captured } = createTestEnv();
    context.set('floor', new BehaviorSubject<unknown>(0.5));

    await run(hooks, '@expr/unbound_query', {
      with: {
        filtered: {
          cte: {
            unbound_query: 'SELECT * FROM events WHERE score >= {floor:Float64}',
          },
        },
      },
      from: 'filtered',
      select: 'count()',
    });

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 0.5 });

    hooks.dispose();
  });

  test('a child reactively re-binds when its context param updates', async () => {
    const { context, hooks, captured } = createTestEnv();
    const maxRows$ = new BehaviorSubject<unknown>(10);
    context.set('maxRows', maxRows$);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          from: { unbound_query: 'SELECT * FROM t WHERE n < {maxRows:Int}' },
          select: 'n',
        },
        hooks.context,
      );
    });
    const sub = result$.subscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));

    maxRows$.next(20);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const params = toFragmentObject(lastCall(captured).fragment).parameters ?? {};
    expect(params).toMatchObject({ qp0: 20 });

    sub.unsubscribe();
    hooks.dispose();
  });

  test('throws when context resolves a parameter to a non-scalar value', async () => {
    const { context, hooks } = createTestEnv();
    context.set('maxRows', new BehaviorSubject<unknown>({ not: 'a scalar' }));

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: { unbound_query: 'SELECT * FROM t WHERE n < {maxRows:Int}' },
        select: 'n',
      });
    } catch (err) {
      caught = err;
    }
    expect(String(caught)).toMatch(/must resolve to a scalar/);

    hooks.dispose();
  });

  test('throws when context resolves a table identifier to a non-Table value', async () => {
    const { context, hooks } = createTestEnv();
    context.set('events', new BehaviorSubject<unknown>('not-a-table'));

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: { unbound_query: 'SELECT * FROM events' },
        select: 'id',
      });
    } catch (err) {
      caught = err;
    }
    expect(String(caught)).toMatch(/referenced as a table/);

    hooks.dispose();
  });
});
