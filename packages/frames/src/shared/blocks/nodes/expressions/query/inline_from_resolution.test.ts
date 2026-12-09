import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { tableFromArrays } from '@uwdata/flechette';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { TableExpressionTextError } from '@noemata/sql/table_expression_text_error.ts';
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
  bindMockStatement,
  createMockFrameRuntime,
  compileMockNodeForDatabase,
} from '../../testing/create_mock_db_runtime.ts';
import {
  FromRelationExpressionError,
  FromRelationNameError,
  InvalidFromQueryError,
  InvalidTableReferenceError,
} from './query_errors.ts';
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

async function createTestEnv() {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });

  const captured: Captured[] = [];
  // Every query goes to the engine spy, inline tables included: the subject
  // here is what reaches the engine, not the in-memory fast path.
  const compileViewQuery = vi.fn((query: QueryNode, _context?: DBQueryContext): CompiledQuery => {
    return compileMockNodeForDatabase(query);
  });

  const engineQuery = vi.fn(async (query: QueryFragment, options?: QueryOptions) => {
    captured.push({ fragment: query, options });
    return makeTable();
  });

  const frameRuntime = createMockFrameRuntime({
    engine: { query: engineQuery },
    compileViewQuery,
  });

  const registry = createExpressionRegistry();
  // The inline `from:` path compiles each non-query expression via
  // `useCompiler`; the registry resolves lazily, so preload the
  // compilers we exercise to avoid `BlockSuspendSignal`. `@expr/context`
  // + `@expr/query` cover the wrapped-inner-query case.
  await Promise.all(
    [
      '@expr/literal',
      '@expr/get_context',
      '@expr/context',
      '@expr/query',
      '@expr/struct/query',
    ].map((t) => registry.get(t)),
  );

  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
  // The engine root seeds this; these envs build a bare `Context`.
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));

  return { context, hooks, captured };
}

async function run<T extends Parameters<typeof useQuery>[0]>(
  hooks: Hooks,
  type: T,
  input: Parameters<typeof useQuery>[1],
) {
  let result$!: Observable<Table>;
  hooks.cycle(() => {
    result$ = useQuery(type, input, hooks.context);
  });
  await firstValueFrom(result$);
}

function lastCall(captured: Captured[]): Captured {
  const c = captured.at(-1);
  if (!c) {
    throw new Error('engine.query was not called');
  }
  return c;
}

describe('non-query expressions in `from:`', () => {
  test('@expr/literal Table in top-level `from:` is injected as external table', async () => {
    const { hooks, captured } = await createTestEnv();
    const users = makeTable([{ id: 1 }, { id: 2 }]);

    await run(hooks, '@expr/unbound_query', {
      from: { '@expr/literal': users },
      select: 'id',
    });

    const call = lastCall(captured);
    const fragment = toFragmentObject(call.fragment);
    expect(fragment.sql).toMatch(/__inline_from/);
    expect(call.options?.data?.get('__inline_from')).toBe(users);

    hooks.dispose();
  });

  test('@expr/get_context resolving to a Table in `from:` is injected as external table', async () => {
    const { context, hooks, captured } = await createTestEnv();
    const events = makeTable([{ id: 1 }]);
    context.set('events', new BehaviorSubject<unknown>(events));

    await run(hooks, '@expr/unbound_query', {
      from: { '@expr/get_context': 'events' },
      select: 'id',
    });

    const call = lastCall(captured);
    expect(call.options?.data?.get('__inline_from')).toBe(events);

    hooks.dispose();
  });

  test('non-query expression nested inside a tagged query `from:` uses the path-based id', async () => {
    const { hooks, captured } = await createTestEnv();
    const users = makeTable([{ id: 7 }]);

    await run(hooks, '@expr/unbound_query', {
      from: {
        unbound_query: {
          from: { '@expr/literal': users },
          select: 'id',
        },
      },
      select: 'id',
    });

    const call = lastCall(captured);
    const fragment = toFragmentObject(call.fragment);
    // The non-query expression is at root.from.from, so the
    // identifier carries the path through the outer subquery.
    expect(fragment.sql).toMatch(/__inline_from_from/);
    expect(call.options?.data?.get('__inline_from_from')).toBe(users);

    hooks.dispose();
  });

  test('non-query expression inside a `with.<name>.cte` body `from:`', async () => {
    const { hooks, captured } = await createTestEnv();
    const events = makeTable([{ id: 1 }]);

    await run(hooks, '@expr/unbound_query', {
      with: {
        recent: {
          cte: {
            unbound_query: {
              from: { '@expr/literal': events },
              select: 'id',
            },
          },
        },
      },
      from: 'recent',
      select: 'id',
    });

    const call = lastCall(captured);
    expect(call.options?.data?.get('__inline_with_recent_cte_from')).toBe(events);

    hooks.dispose();
  });

  test('non-query expression as a `with.<name>.cte` body binds a table that the CTE reads', async () => {
    const { hooks, captured } = await createTestEnv();
    const events = makeTable([{ id: 1 }, { id: 2 }]);

    await run(hooks, '@expr/unbound_query', {
      with: {
        events: { cte: { '@expr/literal': events } },
      },
      from: 'events',
      select: 'id',
    });

    const call = lastCall(captured);
    expect(call.options?.data?.get('__inline_with_events_cte')).toBe(events);
    expect(toFragmentObject(call.fragment).sql.replace(/\s+/g, ' ')).toContain(
      'WITH events AS (SELECT * FROM __inline_with_events_cte) SELECT id FROM events',
    );

    hooks.dispose();
  });

  test('extracted non-query CTE coexists with regular CTEs in the same `with`', async () => {
    const { hooks, captured } = await createTestEnv();
    const events = makeTable([{ id: 1 }]);

    await run(hooks, '@expr/unbound_query', {
      with: {
        events: { cte: { '@expr/literal': events } },
        recent: { cte: { unbound_query: 'SELECT * FROM events' } },
      },
      from: 'recent',
      select: 'id',
    });

    const call = lastCall(captured);
    expect(call.options?.data?.get('__inline_with_events_cte')).toBe(events);
    // Both CTEs remain. `recent` reads `events`, which reads the external table.
    expect(toFragmentObject(call.fragment).sql.replace(/\s+/g, ' ')).toContain(
      'WITH events AS (SELECT * FROM __inline_with_events_cte), recent AS (SELECT * FROM events)',
    );

    hooks.dispose();
  });

  test('a Subject driving the inline expression re-runs the query when it emits a new Table', async () => {
    const { context, hooks, captured } = await createTestEnv();
    const a = makeTable([{ id: 1 }]);
    const b = makeTable([{ id: 2 }]);
    const table$ = new BehaviorSubject<unknown>(a);
    context.set('events', table$);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        {
          from: { '@expr/get_context': 'events' },
          select: 'id',
        },
        hooks.context,
      );
    });
    const sub = result$.subscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lastCall(captured).options?.data?.get('__inline_from')).toBe(a);

    table$.next(b);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lastCall(captured).options?.data?.get('__inline_from')).toBe(b);

    sub.unsubscribe();
    hooks.dispose();
  });

  test.each([
    [
      'a table function',
      {
        '@expr/struct/query': {
          table_function: { name: 'numbers', arguments: [{ '@expr/literal': '3' }] },
        },
      },
      'SELECT id FROM numbers(3)',
    ],
    [
      'an identifier',
      { '@expr/struct/query': { identifier: 'my events' } },
      'SELECT id FROM `my events`',
    ],
    [
      'a nested query',
      { '@expr/struct/query': { unbound_query: { from: 'events', select: 'id' } } },
      'SELECT id FROM (SELECT id FROM events)',
    ],
  ])('a `from` expression that resolves to %s reads that relation', async (_, from, sql) => {
    const { hooks, captured } = await createTestEnv();

    await run(hooks, '@expr/unbound_query', { from, select: 'id' });

    const call = lastCall(captured);
    expect(toFragmentObject(call.fragment).sql.replace(/\s+/g, ' ')).toContain(sql);
    expect(call.options?.data?.size ?? 0).toBe(0);
    hooks.dispose();
  });

  test.each([
    ['a table name', 'events', 'FROM events'],
    ['a table function call', 'numbers(10)', 'FROM numbers(10)'],
  ])('reads %s from a `from` expression as text written in the slot', async (_, text, sql) => {
    const { hooks, captured } = await createTestEnv();

    await run(hooks, '@expr/unbound_query', { from: { '@expr/literal': text }, select: 'id' });

    const call = lastCall(captured);
    expect(toFragmentObject(call.fragment).sql).toContain(sql);
    expect(call.options?.data?.size ?? 0).toBe(0);
    hooks.dispose();
  });

  test('rejects text from a `from` expression that is not a table name or function call', async () => {
    const { hooks, captured } = await createTestEnv();

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/literal': 'events FINAL' },
        select: 'id',
      });
    } catch (err) {
      caught = err;
    }
    expect(TableExpressionTextError.is(caught)).toBe(true);
    expect(captured).toEqual([]);
    hooks.dispose();
  });

  test('reads a table name with a hyphen from an identifier part, and rejects it as text', async () => {
    const { hooks, captured } = await createTestEnv();

    await run(hooks, '@expr/unbound_query', {
      from: { '@expr/struct/query': { identifier: 'http-metrics' } },
      select: 'id',
    });
    expect(toFragmentObject(lastCall(captured).fragment).sql).toContain('FROM `http-metrics`');

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/literal': 'http-metrics' },
        select: 'id',
      });
    } catch (err) {
      caught = err;
    }
    expect(TableExpressionTextError.is(caught)).toBe(true);
    hooks.dispose();
  });

  test('a `from` expression switches between a Table and a relation', async () => {
    const { context, hooks, captured } = await createTestEnv();
    const a = makeTable([{ id: 1 }]);
    const b = makeTable([{ id: 2 }]);
    const source$ = new BehaviorSubject<unknown>(a);
    context.set('source', source$);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        { from: { '@expr/get_context': 'source' }, select: 'id' },
        hooks.context,
      );
    });
    const sub = result$.subscribe();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(lastCall(captured).options?.data?.get('__inline_from')).toBe(a);

    source$.next({ identifier: 'events' });
    await settle();
    expect(toFragmentObject(lastCall(captured).fragment).sql).toMatch(/FROM events/);

    source$.next(b);
    await settle();
    expect(lastCall(captured).options?.data?.get('__inline_from')).toBe(b);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('throws when a `from` expression resolves to a relation that holds an expression', async () => {
    const { hooks } = await createTestEnv();

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: {
          '@expr/literal': {
            unbound_query: { from: 'events', limit: { '@expr/literal': 1 } },
          },
        },
        select: 'id',
      });
    } catch (err) {
      caught = err;
    }
    expect(String(caught)).toMatch(/holds an `@expr\/\*` expression/);

    hooks.dispose();
  });

  test('throws a table-source error when a `from` expression resolves to a non-string non-table', async () => {
    const { hooks } = await createTestEnv();

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/literal': 42 },
        select: 'id',
      });
    } catch (err) {
      caught = err;
    }
    const message = String(caught);
    expect(message).toMatch(/must resolve to table data/);
    expect(message).not.toContain('__inline_from');

    hooks.dispose();
  });

  test('an @expr/context-wrapped inner @expr/query executes and resolves as an external table', async () => {
    const { hooks, captured } = await createTestEnv();

    // `@expr/context` is not one of the four recognized query tags, so
    // the walk does not compose it as a SQL subquery. It is treated as a
    // non-query `from:` leaf: the wrapper runs the inner `@expr/query`
    // under the extended context, and that query's `Table` result is
    // injected as external data under `__inline_from`. Resolution still
    // works — the inner query just executes and materializes instead of
    // composing into the outer SQL.
    await run(hooks, '@expr/unbound_query', {
      from: {
        '@expr/context': {
          extend: { flag: { '@expr/literal': true } },
          expression: { '@expr/query': 'SELECT 1 AS id' },
        },
      },
      select: 'id',
    });

    // The outer query references the materialized inner result as an
    // external table.
    const outer = lastCall(captured);
    expect(outer.options?.data?.get('__inline_from')).toBeInstanceOf(Table);
    expect(toFragmentObject(outer.fragment).sql).toMatch(/__inline_from/);

    // The inner query ran as its own execution (a separate engine.query
    // call) — i.e. it materialized rather than composing into outer SQL.
    const innerRan = captured.some((c) => /SELECT 1 AS id/.test(toFragmentObject(c.fragment).sql));
    expect(innerRan).toBe(true);

    hooks.dispose();
  });

  describe('relations returned by a `from` expression', () => {
    /** The SQL and external tables of each engine call, in order. */
    const calls = (captured: Captured[]) =>
      captured.map(({ fragment, options }) => ({
        sql: toFragmentObject(fragment).sql.replace(/\s+/g, ' '),
        tables: [...(options?.data?.keys() ?? [])],
      }));

    async function errorOf(hooks: Hooks, input: Parameters<typeof useQuery>[1]) {
      try {
        await run(hooks, '@expr/unbound_query', input);
      } catch (error) {
        return error;
      }
      throw new Error('the query did not fail');
    }

    test('rejects a returned query with an expression in its CTE', async () => {
      const { hooks, captured } = await createTestEnv();

      const error = await errorOf(hooks, {
        with: { events: { cte: { '@expr/literal': makeTable([{ id: 1 }]) } } },
        from: {
          '@expr/literal': {
            unbound_query: {
              with: { events: { cte: { '@expr/get_context': 'other' } } },
              from: 'events',
            },
          },
        },
        select: 'id',
      });

      expect(FromRelationExpressionError.is(error)).toBe(true);
      expect(captured).toEqual([]);
      hooks.dispose();
    });

    const identifier = (name: string) => ({ '@expr/struct/query': { identifier: name } });

    test.each([
      [
        'its `from` and join source',
        {
          from: identifier('my events'),
          left_join: { from: identifier('my users'), as: 'u', using: 'id' },
        },
        'FROM `my events` LEFT JOIN `my users` AS u USING (id)',
      ],
      [
        'its union arms',
        { union_all: [identifier('my events'), identifier('more events')] },
        'SELECT * FROM `my events` UNION ALL SELECT * FROM `more events`',
      ],
    ])('reads identifier parts in %s of a returned query', async (_, level, sql) => {
      const { hooks, captured } = await createTestEnv();

      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/struct/query': { unbound_query: level } },
        select: 'id',
      });

      expect(calls(captured)).toEqual([{ sql: expect.stringContaining(sql), tables: [] }]);
      hooks.dispose();
    });

    const queryLog = {
      table_function: { name: 'merge', arguments: ["'system'", "'^query_log$'"] },
    };

    test.each([
      ['one server', { '@expr/struct/query': queryLog }, "FROM merge('system', '^query_log$')"],
      [
        'every replica',
        {
          '@expr/struct/query': {
            table_function: { name: 'clusterAllReplicas', arguments: ['_cluster_name', queryLog] },
          },
        },
        "FROM clusterAllReplicas(_cluster_name, merge('system', '^query_log$'))",
      ],
    ])('reads the query log of %s through a returned table function', async (_, from, sql) => {
      const { hooks, captured } = await createTestEnv();

      await run(hooks, '@expr/unbound_query', { from, select: 'count()' });

      expect(calls(captured)).toEqual([{ sql: expect.stringContaining(sql), tables: [] }]);
      hooks.dispose();
    });

    test('union arms whose expressions differ in column order bind separately', async () => {
      const { hooks, captured } = await createTestEnv();
      const arm = (as: Record<string, string>) => ({
        '@expr/unbound_query': { from: 'points', select: { as } },
      });

      await run(hooks, '@expr/unbound_query', {
        union_all: [arm({ a: 'x', b: 'y' }), arm({ b: 'y', a: 'x' })],
      });

      expect(
        calls(captured).map(({ sql }) => sql.match(/SELECT ([^()]*) FROM points/)?.[1]),
      ).toEqual(['x AS a, y AS b', 'y AS b, x AS a', undefined]);
      expect(calls(captured).at(-1)!.tables).toEqual([
        '__inline_union_all_0',
        '__inline_union_all_1',
      ]);
      hooks.dispose();
    });

    test('a generated binding id avoids the name of an authored CTE', async () => {
      const { hooks, captured } = await createTestEnv();
      const users = makeTable([{ id: 1 }]);

      await run(hooks, '@expr/unbound_query', {
        with: { __inline_from: { cte: { '@expr/literal': users } } },
        from: { '@expr/literal': { identifier: 'events' } },
        inner_join: { from: '__inline_from', using: 'id' },
        select: 'id',
      });

      const cteTable = '__inline_with_____inline__from_cte';
      const [call] = calls(captured);
      expect(call).toEqual({
        sql: expect.stringContaining(
          `WITH __inline_from AS (SELECT * FROM ${cteTable}) SELECT id FROM events INNER JOIN __inline_from USING (id)`,
        ),
        tables: [cteTable],
      });
      expect(lastCall(captured).options?.data?.get(cteTable)).toBe(users);
      hooks.dispose();
    });

    test('rejects a returned query that does not match the query schema', async () => {
      const { hooks, captured } = await createTestEnv();

      const error = await errorOf(hooks, {
        from: { '@expr/literal': { unbound_query: { from: 'events', limti: 1 } } },
        select: 'id',
      });

      expect(InvalidFromQueryError.is(error)).toBe(true);
      expect(captured).toEqual([]);
      hooks.dispose();
    });

    test('binds table data in a returned query as an external table', async () => {
      const { context, hooks, captured } = await createTestEnv();
      const events = makeTable([{ id: 1 }]);
      context.set('events', new BehaviorSubject<unknown>(events));

      await run(hooks, '@expr/unbound_query', {
        from: {
          '@expr/struct/query': {
            unbound_query: { from: { '@expr/get_context': 'events' }, select: 'id' },
          },
        },
        select: 'id',
      });

      expect(calls(captured)).toEqual([
        {
          sql: expect.stringContaining('FROM (SELECT id FROM __inline_from_from)'),
          tables: ['__inline_from_from'],
        },
      ]);
      expect(lastCall(captured).options?.data?.get('__inline_from_from')).toBe(events);
      hooks.dispose();
    });

    test('a binding id avoids a name in the SQL text of a returned query', async () => {
      const { hooks, captured } = await createTestEnv();
      const points = makeTable([{ id: 1 }]);

      await run(hooks, '@expr/unbound_query', {
        union_all: [
          { '@expr/literal': { query: 'SELECT id FROM __inline_union_all_1' } },
          { '@expr/literal': points },
        ],
      });

      const [call] = calls(captured);
      expect(call).toEqual({
        sql: expect.stringContaining('SELECT id FROM __inline_union_all_1)'),
        tables: ['__inline_union_all_1_1'],
      });
      expect(call!.sql).toContain('SELECT * FROM __inline_union_all_1_1');
      expect(lastCall(captured).options?.data?.get('__inline_union_all_1_1')).toBe(points);
      hooks.dispose();
    });

    test.each([
      ['an identifier', { identifier: '__inline_union_all_1' }],
      ['raw SQL', { query: 'SELECT id FROM __inline_union_all_1' }],
      ['a backtick-quoted name', { query: { from: '`__inline_union_all_1`' } }],
    ])(
      'rejects a relation from context that names the table of another `from` expression in %s',
      async (_, relation) => {
        const { context, hooks, captured } = await createTestEnv();
        context.set('relation', new BehaviorSubject<unknown>(relation));

        const error = await errorOf(hooks, {
          union_all: [
            { '@expr/get_context': 'relation' },
            { '@expr/literal': makeTable([{ id: 1 }]) },
          ],
        });

        expect(FromRelationNameError.is(error) && error.relationName).toBe('__inline_union_all_1');
        expect(captured).toEqual([]);
        hooks.dispose();
      },
    );

    test('rejects a relation from context that names the table of an expression CTE', async () => {
      const { context, hooks, captured } = await createTestEnv();
      context.set(
        'relation',
        new BehaviorSubject<unknown>({ identifier: '__inline_with_events_cte' }),
      );

      const error = await errorOf(hooks, {
        with: { events: { cte: { '@expr/literal': makeTable([{ id: 1 }]) } } },
        from: { '@expr/get_context': 'relation' },
        inner_join: { from: 'events', using: 'id' },
      });

      expect(FromRelationNameError.is(error) && error.relationName).toBe(
        '__inline_with_events_cte',
      );
      expect(captured).toEqual([]);
      hooks.dispose();
    });

    test.each([
      ['an inactive sort', { from: 'events', order_by: undefined }, 'SELECT * FROM events'],
      ['an undefined union', { from: 'events', union_all: undefined }, 'SELECT * FROM events'],
      [
        'a bigint parameter',
        { from: 'events', where: { sql: 'id = {id:UInt64}', parameters: { id: 2n ** 63n } } },
        'WHERE id = {qp0:UInt64}',
      ],
    ])('runs a returned query with %s', async (_, level, sql) => {
      const { hooks, captured } = await createTestEnv();

      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/literal': { unbound_query: level } },
      });

      expect(calls(captured)).toEqual([{ sql: expect.stringContaining(sql), tables: [] }]);
      expect(calls(captured)[0]!.sql).not.toContain('ORDER BY');
      hooks.dispose();
    });

    test('a table-valued CTE of each union arm reads its own external table', async () => {
      const { context, hooks, captured } = await createTestEnv();
      const first = makeTable([{ id: 1 }]);
      const second = makeTable([{ id: 2 }]);
      context.set('first', new BehaviorSubject<unknown>(first));
      context.set('second', new BehaviorSubject<unknown>(second));
      const arm = (key: string) => ({
        '@expr/struct/query': {
          unbound_query: {
            with: { events: { cte: { '@expr/get_context': key } } },
            from: 'events',
          },
        },
      });

      await run(hooks, '@expr/unbound_query', { union_all: [arm('first'), arm('second')] });

      const [call] = calls(captured);
      expect(call).toEqual({
        sql: expect.stringContaining(
          'WITH events AS (SELECT * FROM __inline_union_all_0_with_events_cte) SELECT * FROM events',
        ),
        tables: ['__inline_union_all_0_with_events_cte', '__inline_union_all_1_with_events_cte'],
      });
      expect(call!.sql).toContain(
        'WITH events AS (SELECT * FROM __inline_union_all_1_with_events_cte) SELECT * FROM events',
      );
      const data = lastCall(captured).options?.data;
      expect([
        data?.get('__inline_union_all_0_with_events_cte'),
        data?.get('__inline_union_all_1_with_events_cte'),
      ]).toEqual([first, second]);
      hooks.dispose();
    });

    test('an expression CTE of each union arm reads its own external table', async () => {
      const { context, hooks, captured } = await createTestEnv();
      const first = makeTable([{ id: 1 }]);
      const second = makeTable([{ id: 2 }]);
      context.set('first', new BehaviorSubject<unknown>(first));
      context.set('second', new BehaviorSubject<unknown>(second));
      const arm = (key: string) => ({
        unbound_query: { with: { events: { cte: { '@expr/get_context': key } } }, from: 'events' },
      });

      await run(hooks, '@expr/unbound_query', { union_all: [arm('first'), arm('second')] });

      const data = lastCall(captured).options?.data;
      expect([
        data?.get('__inline_union_all_0_with_events_cte'),
        data?.get('__inline_union_all_1_with_events_cte'),
      ]).toEqual([first, second]);
      hooks.dispose();
    });

    test('a local CTE of one union arm does not hide the context table another arm reads', async () => {
      const { context, hooks, captured } = await createTestEnv();
      const events = makeTable([{ id: 2 }]);
      context.set('events', new BehaviorSubject<unknown>(events));

      await run(hooks, '@expr/unbound_query', {
        union_all: [
          {
            unbound_query: {
              with: { events: { cte: { unbound_query: 'SELECT 1 AS id' } } },
              from: 'events',
            },
          },
          { unbound_query: { from: 'events' } },
        ],
      });

      expect(calls(captured).map(({ tables }) => tables)).toEqual([['events']]);
      expect(lastCall(captured).options?.data?.get('events')).toBe(events);
      hooks.dispose();
    });

    test('a local CTE of one union arm does not hide an outer CTE another arm reads', async () => {
      const { hooks, captured } = await createTestEnv();
      const events = makeTable([{ id: 2 }]);

      await run(hooks, '@expr/unbound_query', {
        with: { events: { cte: { '@expr/literal': events } } },
        from: {
          unbound_query: {
            union_all: [
              {
                unbound_query: {
                  with: { events: { cte: { unbound_query: 'SELECT 1 AS id' } } },
                  from: 'events',
                },
              },
              { unbound_query: { from: 'events' } },
            ],
          },
        },
      });

      expect(calls(captured).map(({ tables }) => tables)).toEqual([['__inline_with_events_cte']]);
      expect(lastCall(captured).options?.data?.get('__inline_with_events_cte')).toBe(events);
      hooks.dispose();
    });

    test('a rebuilt query keeps the binding id of a `from` table', async () => {
      const { context, hooks, captured } = await createTestEnv();
      const points = makeTable([{ id: 1 }]);
      context.set('lookup__inline_from', new BehaviorSubject<unknown>({ identifier: 'events' }));

      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/literal': points },
        inner_join: { from: { '@expr/get_context': 'lookup__inline_from' }, using: 'id' },
        select: 'id',
      });

      expect(calls(captured)).toEqual([
        {
          sql: expect.stringContaining('FROM __inline_from_1 INNER JOIN events USING (id)'),
          tables: ['__inline_from_1'],
        },
      ]);
      expect(lastCall(captured).options?.data?.get('__inline_from_1')).toBe(points);
      hooks.dispose();
    });

    const numbers = {
      table_function: {
        name: 'numbers',
        arguments: [{ sql: '{n:UInt64}', parameters: { n: 3n } }],
      },
    };

    test.each([
      ['written in the query', numbers],
      ['returned by an expression', { '@expr/literal': numbers }],
    ])('passes a bigint parameter of a table function %s', async (_, from) => {
      const { hooks, captured } = await createTestEnv();

      await run(hooks, '@expr/unbound_query', { from, select: 'number' });

      expect(calls(captured)).toEqual([
        { sql: expect.stringContaining('FROM numbers({qp0:UInt64})'), tables: [] },
      ]);
      expect(toFragmentObject(lastCall(captured).fragment).parameters?.qp0).toBe(3n);
      hooks.dispose();
    });

    test.each([
      ['false', false],
      ['an array', []],
      ['a number', 23],
    ])('rejects a returned query whose `with` is %s', async (_, clause) => {
      const { hooks, captured } = await createTestEnv();

      const error = await errorOf(hooks, {
        from: { '@expr/literal': { unbound_query: { from: 'events', with: clause } } },
      });

      expect(InvalidFromQueryError.is(error) && error.issues.join()).toContain(
        '/unbound_query/with',
      );
      expect(captured).toEqual([]);
      hooks.dispose();
    });

    test('one update of a source that both union arms read plans the query once', async () => {
      const { context, hooks, captured } = await createTestEnv();
      const source$ = new BehaviorSubject<unknown>(makeTable([{ id: 1 }]));
      context.set('source', source$);

      let result$!: Observable<Table>;
      hooks.cycle(() => {
        result$ = useQuery(
          '@expr/unbound_query',
          {
            union_all: [{ '@expr/get_context': 'source' }, { '@expr/get_context': 'source' }],
          },
          hooks.context,
        );
      });
      const sub = result$.subscribe();
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
      await settle();
      source$.next({ identifier: 'events' });
      await settle();

      expect(calls(captured)).toEqual([
        {
          sql: 'SELECT * FROM (SELECT * FROM __inline_union_all_0 UNION ALL SELECT * FROM __inline_union_all_0) WHERE __test_remote_only()',
          tables: ['__inline_union_all_0'],
        },
        {
          sql: 'SELECT * FROM (SELECT * FROM events UNION ALL SELECT * FROM events) WHERE __test_remote_only()',
          tables: [],
        },
      ]);
      sub.unsubscribe();
      hooks.dispose();
    });

    test('a returned identifier that equals the binding id reads the database table', async () => {
      const { hooks, captured } = await createTestEnv();

      await run(hooks, '@expr/unbound_query', {
        from: { '@expr/literal': { identifier: '__inline_from' } },
        select: 'id',
      });

      expect(calls(captured)).toEqual([
        {
          sql: 'SELECT * FROM (SELECT id FROM __inline_from) WHERE __test_remote_only()',
          tables: [],
        },
      ]);
      hooks.dispose();
    });

    test.each([
      ['a null call', { table_function: null }],
      [
        'a call with an extra key',
        { table_function: { name: 'numbers', arguments: ['3'] }, alias: 'n' },
      ],
      ['a call without arguments', { table_function: { name: 'numbers' } }],
    ])('rejects a returned table function that is %s', async (_, value) => {
      const { hooks, captured } = await createTestEnv();

      const error = await errorOf(hooks, { from: { '@expr/literal': value }, select: 'id' });

      expect(InvalidTableReferenceError.is(error) && error.binding).toBe('from');
      expect(captured).toEqual([]);
      hooks.dispose();
    });
  });

  test('rejects an identifier result for a CTE body that requires table data', async () => {
    const { hooks } = await createTestEnv();

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        with: { events: { cte: { '@expr/literal': { identifier: 'raw_events' } } } },
        from: 'events',
        select: 'id',
      });
    } catch (error) {
      caught = error;
    }

    expect(String(caught)).toContain(
      'The expression of CTE "events" resolved to object, but a CTE expression must resolve to table data',
    );
    hooks.dispose();
  });
});

describe('value expressions in `limit:`', () => {
  /** The SQL of `fragment` with its values bound, as the driver sends it; a `limit` value prints as a placeholder. */
  const boundSQL = (fragment: QueryFragment): string => bindMockStatement(fragment).readable;

  test('a literal `limit` expression is inlined as a LIMIT literal', async () => {
    const { hooks, captured } = await createTestEnv();

    await run(hooks, '@expr/unbound_query', {
      from: 'spans',
      select: 'id',
      limit: { '@expr/literal': 5 },
    });

    expect(boundSQL(lastCall(captured).fragment)).toMatch(/LIMIT 5\b/);

    hooks.dispose();
  });

  test('a `limit` expression resolving from context is inlined', async () => {
    const { context, hooks, captured } = await createTestEnv();
    context.set('pageSize', new BehaviorSubject<unknown>(20));

    await run(hooks, '@expr/unbound_query', {
      from: 'spans',
      select: 'id',
      limit: { '@expr/get_context': 'pageSize' },
    });

    expect(boundSQL(lastCall(captured).fragment)).toMatch(/LIMIT 20\b/);

    hooks.dispose();
  });

  test('a context-resolved `[limit, offset]` renders LIMIT n OFFSET m', async () => {
    const { context, hooks, captured } = await createTestEnv();
    context.set('page', new BehaviorSubject<unknown>([10, 5]));

    await run(hooks, '@expr/unbound_query', {
      from: 'spans',
      select: 'id',
      limit: { '@expr/get_context': 'page' },
    });

    expect(boundSQL(lastCall(captured).fragment)).toMatch(/LIMIT 5, 10\b/);

    hooks.dispose();
  });

  test('re-runs the query when the limit expression emits a new value', async () => {
    const { context, hooks, captured } = await createTestEnv();
    const limit$ = new BehaviorSubject<unknown>(10);
    context.set('pageSize', limit$);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery(
        '@expr/unbound_query',
        { from: 'spans', select: 'id', limit: { '@expr/get_context': 'pageSize' } },
        hooks.context,
      );
    });
    const sub = result$.subscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(boundSQL(lastCall(captured).fragment)).toMatch(/LIMIT 10\b/);

    limit$.next(50);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(boundSQL(lastCall(captured).fragment)).toMatch(/LIMIT 50\b/);

    sub.unsubscribe();
    hooks.dispose();
  });

  test('throws when a `limit` expression resolves to a non-limit value', async () => {
    const { hooks } = await createTestEnv();

    let caught: unknown;
    try {
      await run(hooks, '@expr/unbound_query', {
        from: 'spans',
        select: 'id',
        limit: { '@expr/literal': 'lots' },
      });
    } catch (err) {
      caught = err;
    }
    expect(String(caught)).toMatch(/must resolve to a number/);

    hooks.dispose();
  });
});
