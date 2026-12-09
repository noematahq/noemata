import { trace } from '@opentelemetry/api';
import { lastValueFrom } from 'rxjs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { q } from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { emptyViewInstance } from '../view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import type { QueryOptions } from './query_options.ts';
import { planSQL } from './engine_plan.ts';
import { planId } from './plan_id.ts';
import { planValues } from './plan_values.ts';
import { UnboundPlaceholderError } from './plan_values_errors.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

/** A mock engine whose database answers through `query`. */
function engineWith(
  query = vi.fn(async (_query: QueryFragment, _options?: QueryOptions) => Table.fromArrays({})),
) {
  return { engine: createMockDBEngine({ query }), query };
}

describe('plans and their execution', () => {
  it('plans a query into what a caller still has to bind: its holes and key', () => {
    const { engine } = engineWith();
    const plan = engine.plan(
      engine.compileStatement(
        EMPTY_VIEW,
        q.uncached.syntax.statement({
          sql: 'SELECT name FROM t WHERE id = {id:UInt64} LIMIT {n:Int32}',
          parameters: { n: 5 },
        }),
      ),
      { closed: true },
    );

    // The value of the text takes a position, and the free placeholder the hole after it.
    expect({ holes: plan.holes, values: plan.values }).toEqual({
      holes: [{ constant: { type: 'Int32' } }, { lookup: { name: 'id', type: 'UInt64' } }],
      values: [5, undefined],
    });
    expect(planSQL(plan)).toBe('SELECT name FROM t WHERE id = {qp1:UInt64} LIMIT {qp0:Int32}');
    expect(plan.id).toBe(planId(plan.statementKey));
    expect(plan.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('composes the statement of a plan once for its lifetime, and prints it only for a reader of the text', async () => {
    // A recording span reads the text of an accepted statement; no tracer records here.
    trace.disable();
    const composed = vi.spyOn(testDialect, 'ast');
    const printed = vi.spyOn(testDialect, 'print');
    onTestFinished(() => {
      composed.mockRestore();
      printed.mockRestore();
    });
    const { engine, query } = engineWith();
    const ext = Table.fromArrays({ id: [1, 2, 3], name: ['a', 'b', 'c'] });
    const counts = () => ({
      composed: composed.mock.calls.length,
      printed: printed.mock.calls.length,
    });
    const run = async (lifetime: DisposableStack | null) => {
      composed.mockClear();
      printed.mockClear();
      const plan = engine.plan(
        engine.compileStatement(
          EMPTY_VIEW,
          q.uncached.syntax.statement('SELECT name FROM ext WHERE id > 1'),
        ),
        lifetime === null ? { closed: true } : { lifetime },
      );
      const planned = counts();
      const table = await lastValueFrom(engine.execute(plan, { tables: new Map([['ext', ext]]) }));
      const executed = counts();
      const { source } = table;
      const text = source !== undefined && 'database' in source ? source.database.query?.text : '';
      return { planned, executed, rows: table.toRecords(), text, read: counts() };
    };
    using lifetime = new DisposableStack();
    const result = {
      rows: [{ name: 'b' }, { name: 'c' }],
      text: 'SELECT name FROM ext WHERE id > 1',
    };
    expect({
      owned: await run(lifetime),
      unowned: await run(null),
      database: query.mock.calls,
    }).toEqual({
      // The execution reads the statement that the plan holds open, and the provenance prints it.
      owned: {
        planned: { composed: 1, printed: 0 },
        executed: { composed: 1, printed: 0 },
        ...result,
        read: { composed: 1, printed: 1 },
      },
      // A plan without a lifetime closed its statement: the execution and the print each compose it again.
      unowned: {
        planned: { composed: 1, printed: 0 },
        executed: { composed: 2, printed: 0 },
        ...result,
        read: { composed: 3, printed: 1 },
      },
      database: [],
    });
  });

  it('renders the semantic statement with the values it is handed, the planned ones winning', () => {
    const { engine } = engineWith();
    const query = q.uncached.syntax.statement({
      sql: 'SELECT * FROM t WHERE id = {id:UInt64} LIMIT {n:Int32}',
      parameters: { n: 5 },
    });
    const plan = engine.plan(engine.compileStatement(EMPTY_VIEW, query), { closed: true });
    expect(plan.semantic(query, { id: 7, qp0: 9 })).toEqual({
      inlined: 'SELECT * FROM t WHERE id = 7 LIMIT 5',
      parameterized: 'SELECT * FROM t WHERE id = {id:UInt64} LIMIT {qp0:Int32}',
    });
  });

  it('throws before either route when a placeholder that the context gives a value has none', async () => {
    const { engine, query } = engineWith();
    const plan = engine.plan(
      engine.compileStatement(
        EMPTY_VIEW,
        q.uncached.syntax.statement('SELECT * FROM t WHERE id = {id:UInt64}'),
      ),
      { closed: true },
    );
    const error = await lastValueFrom(engine.execute(plan)).catch((thrown: unknown) => thrown);
    expect({
      unbound: UnboundPlaceholderError.is(error) ? error.placeholder : error,
      queries: query.mock.calls.length,
    }).toEqual({ unbound: 'id', queries: 0 });
  });

  it('executes through the engine as a panel query with the bound and supplied values', async () => {
    const { engine, query } = engineWith();
    const plan = engine.plan(
      engine.compileStatement(
        EMPTY_VIEW,
        q.uncached.syntax.statement({
          sql: 'SELECT * FROM t WHERE id = {id:UInt64} LIMIT {n:Int32}',
          parameters: { n: 5 },
        }),
      ),
      { closed: true },
    );
    await lastValueFrom(engine.execute(plan, { values: planValues(plan, { id: 7 }) }));

    expect(query).toHaveBeenCalledTimes(1);
    const [statement, options] = query.mock.calls[0]!;
    // The statement carries the placeholders its rendering recorded, for binding.
    expect(toFragmentObject(statement)).toEqual({
      sql: 'SELECT * FROM t WHERE id = {qp1:UInt64} LIMIT {qp0:Int32}',
      parameters: { qp0: 5, qp1: 7 },
      placeholders: [
        { name: 'qp1', type: 'UInt64', start: 27, end: 39 },
        { name: 'qp0', type: 'Int32', start: 46, end: 57 },
      ],
    });
    expect(options).toMatchObject({ kind: 'panel', format: 'arrow' });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it('runs a query the caller declares another kind under that kind', async () => {
    const { engine, query } = engineWith();
    await lastValueFrom(
      engine.execute(
        engine.plan(engine.compileStatement(EMPTY_VIEW, q.uncached.syntax.statement('SELECT 1')), {
          closed: true,
        }),
        {
          kind: 'autocomplete',
        },
      ),
    );
    expect(query.mock.calls[0]![1]).toMatchObject({ kind: 'autocomplete' });
  });

  it('serves a query over an inline table in memory, without the engine', async () => {
    const { engine, query } = engineWith();
    const rows = Table.fromArrays({ id: [1, 2, 3] });
    const plan = engine.plan(
      engine.compileStatement(
        EMPTY_VIEW,
        q.uncached.syntax.statement('SELECT id FROM ext ORDER BY id DESC LIMIT 2'),
      ),
      { closed: true },
    );

    const emitted: Table[] = [];
    engine
      .execute(plan, { tables: new Map([['ext', rows]]) })
      .subscribe((table) => emitted.push(table));
    expect(emitted.map((table) => table.toRecords())).toEqual([[{ id: 3 }, { id: 2 }]]);
    expect(query).not.toHaveBeenCalled();
  });

  it('aborts the engine request when its subscriber drops', () => {
    let seen: AbortSignal | undefined;
    const { engine } = engineWith(
      vi.fn(async (_query: QueryFragment, options?: QueryOptions) => {
        seen = options?.signal;
        return Table.fromArrays({});
      }),
    );
    const subscription = engine
      .execute(
        engine.plan(engine.compileStatement(EMPTY_VIEW, q.uncached.syntax.statement('SELECT 1')), {
          closed: true,
        }),
      )
      .subscribe();
    expect(seen?.aborted).toBe(false);
    subscription.unsubscribe();
    expect(seen?.aborted).toBe(true);
  });

  it('refuses to execute a plan it did not make', () => {
    const { engine } = engineWith();
    const foreign = {
      tables: new Set<string>(),
      holes: [],
      values: [],
      statementKey: 'SELECT 1',
      key: 'SELECT 1',
      id: planId('SELECT 1'),
      resources: [],
      semantic: () => ({ inlined: 'SELECT 1', parameterized: 'SELECT 1' }),
    };
    expect(() => engine.execute(foreign)).toThrow(/planned it/);
  });

  it('ties the injected in-memory engine to the subscription', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const result = Promise.withResolvers<Table>();
    const engine = createMockDBEngine({
      inMemoryEngine: {
        execute: (_statement, _tables, { signal }) => ({
          mode: 'worker',
          run: async () => {
            started.resolve(signal);
            return result.promise;
          },
        }),
        render: () => {
          throw new Error('The execution renders nothing.');
        },
      },
    });
    const emitted = vi.fn();
    const subscription = engine
      .execute(
        engine.plan(
          engine.compileStatement(EMPTY_VIEW, q.uncached.syntax.statement('SELECT * FROM ext')),
          { closed: true },
        ),
        {
          tables: new Map([['ext', Table.fromArrays({ id: [1] })]]),
        },
      )
      .subscribe(emitted);
    const signal = await started.promise;
    subscription.unsubscribe();
    expect(signal.aborted).toBe(true);
    result.resolve(Table.fromArrays({ id: [2] }));
    await result.promise;
    expect(emitted).not.toHaveBeenCalled();
  });
});
