import { lastValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { Table } from '@noemata/table/table.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { TEST_COMPILER_DRIVER, discovered, type CompilerFixture } from '../testing/compile_view.ts';
import { buildView, tableBinding } from '../testing/view_fixtures.ts';
import { emptyViewInstance, ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { inlineStatement } from './inline_statement.ts';
import { compileStatement } from './compile_statement.ts';
import type { ViewCompileOptions } from './view_compile_options.ts';

/** The inline tables a compile reads (`ViewCompileOptions.relations`). */
type Relations = ViewCompileOptions['relations'];
import { ViewCompiler } from './view_compiler.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

const WINDOW = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) };

const VIEW = buildView({
  tables: {
    spans: tableBinding({
      scalars: { Model: "Attributes['model']", Requests: 'count()' },
      timestamp: 'Timestamp',
    }),
  },
  bindings: { service: { param: { value: 'checkout' } } },
});

const ROUTE = ViewInvocationNode.unrouted(VIEW);

/** A compiler and a new instance of {@link ROUTE}, which keeps no compile of an earlier call. */
const compiler = (): CompilerFixture => ({
  compiler: new ViewCompiler(
    TEST_COMPILER_DRIVER,
    discovered((table) => (table === 'spans' ? NO_INSTALLED_RESOURCES : undefined)),
  ),
  instance: new ViewInstanceNode(ROUTE, null, TEST_NODE_HOST),
});

/** {@link compileStatement} of `query` under `context` with a new {@link compiler}, at the end of {@link WINDOW}. */
const compileAt = (query: QueryNode, context: DBQueryContext, relations: Relations) => {
  const fixture = compiler();
  return compileStatement(fixture.compiler, fixture.instance, query, context, { relations });
};

const INLINE: Relations = new Set(['evaluation']);

/** The context of a window that starts `shiftMs` after {@link WINDOW}. */
const windowAt = (shiftMs: number): DBQueryContext => ({
  timerange: { start: WINDOW.start + shiftMs, end: WINDOW.end + shiftMs },
  filters: [],
});

/**
 * The rows of a statement over `evaluation` above `bound`, under the root
 * level's context `context`: one invocation of a template with a literal and
 * a context slot, as a workflow binds its alert statements on each run.
 */
const TEMPLATE = q.template(
  'select',
  { bound: 'number', level: 'context' },
  ({ bound, level }, tq) =>
    tq.select({
      items: [tq.selectItem(tq.ident('Model')), tq.selectItem(tq.ident('value'))],
      from: tq.ident('evaluation'),
      where: tq.binary(tq.ident('value'), { greater_than: {} }, bound),
      context: level,
    }),
);

const EVALUATION = Table.fromArrays({ Model: ['a', 'b', 'c'], value: [1, 5, 9] });

/** The rows of `query` compiled through `compile` and executed on a mock engine. */
async function rowsOf(
  query: QueryNode,
  context: DBQueryContext,
  relations: Relations,
  compile: (
    query: QueryNode,
    context: DBQueryContext,
    relations: Relations,
  ) => ReturnType<ViewCompiler['compile']>,
): Promise<Record<string, unknown>[]> {
  const engine = createMockDBEngine({
    compile: (_instance, compiled, at = {}, options) => compile(compiled, at, options?.relations),
  });
  const plan = engine.plan(engine.compileStatement(EMPTY_VIEW, query, context, { relations }), {
    closed: true,
  });
  const table = await lastValueFrom(
    engine.execute(plan, { tables: new Map([['evaluation', EVALUATION]]) }),
  );
  return table.toRecords();
}

describe('compileStatement over inline tables', () => {
  it('returns a statement that reads only inline tables as it is, with the rows of its compile', async () => {
    const context = windowAt(0);
    const query = TEMPLATE.bind({ bound: q.uncached.number(3), level: context });
    const inline = await rowsOf(
      query,
      context,
      INLINE,
      (query, at, relations) => compileAt(query, at, relations).compiled,
    );
    const compiled = await rowsOf(query, context, INLINE, (compiling, at, relations) => {
      const fixture = compiler();
      return fixture.compiler.compile(fixture.instance, compiling, at, { relations });
    });
    expect({ inline, compiled }).toEqual({
      inline: [
        { Model: 'b', value: 5 },
        { Model: 'c', value: 9 },
      ],
      compiled: inline,
    });
  });

  it('inlines the statement in every window', () => {
    const outcomes = [0, 60_000, 120_000].map((shift) => {
      const context = windowAt(shift);
      const query = TEMPLATE.bind({ bound: q.uncached.number(shift), level: context });
      return compileAt(query, context, INLINE).outcome;
    });
    expect(outcomes).toEqual(['inline', 'inline', 'inline']);
  });

  it('compiles a statement that reads a placeholder whose value the compile binds', () => {
    const compile = (sql: string, name: string) => {
      const { compiled, outcome } = compileAt(
        q.uncached.syntax.statement(sql),
        windowAt(0),
        INLINE,
      );
      return { outcome, value: compiled.parameters[name] };
    };
    expect({
      window: compile('SELECT {_time_start:Int64} AS start FROM evaluation', '_time_start'),
      binding: compile('SELECT Model FROM evaluation WHERE Model = {service:String}', 'service'),
      caller: compile('SELECT Model FROM evaluation WHERE value > {bound:Int64}', 'bound'),
    }).toEqual({
      window: { outcome: 'compiled', value: WINDOW.start },
      binding: { outcome: 'compiled', value: 'checkout' },
      caller: { outcome: 'inline', value: undefined },
    });
  });

  it('compiles a statement over a full table', () => {
    const query = structuredQueryToNode({ select: ['Model'], from: 'spans' });
    expect(compileAt(query, windowAt(0), INLINE).outcome).toBe('compiled');
  });
});

describe('inlineStatement', () => {
  const readsWith = (sql: string, relations: Relations) =>
    inlineStatement(
      q.uncached.syntax.statement(sql),
      relations,
      compiler().instance.lowered,
      testDialect,
    ) !== null;
  const reads = (sql: string) => readsWith(sql, INLINE);

  it('accepts a statement whose names a level resolves against no view name', () => {
    expect({
      columns: reads('SELECT Model, value FROM evaluation'),
      // A row scalar of a view table resolves only when the level reads the table.
      qualified: reads('SELECT e.Model FROM evaluation AS e'),
      star: reads('SELECT * FROM evaluation'),
    }).toEqual({ columns: true, qualified: true, star: true });
  });

  it('refuses a statement that reads a view table, a table outside the relations, or a view name', () => {
    expect({
      viewTable: reads('SELECT Model FROM spans'),
      notInline: reads('SELECT Model FROM other'),
      noRelations: readsWith('SELECT Model FROM evaluation', undefined),
      aggregate: reads('SELECT Requests FROM evaluation'),
      binding: reads('SELECT service FROM evaluation'),
      window: reads('SELECT _time_start FROM evaluation'),
      nested: reads('SELECT Model FROM evaluation WHERE value IN (SELECT value FROM spans)'),
    }).toEqual({
      viewTable: false,
      notInline: false,
      noRelations: false,
      aggregate: false,
      binding: false,
      window: false,
      nested: false,
    });
  });

  it('refuses a statement that reads a placeholder its compile binds', () => {
    expect({
      window: reads('SELECT {_time_start:Int64} AS start FROM evaluation'),
      bound: reads('SELECT Model FROM evaluation WHERE value < {_window_end:Int64}'),
      binding: reads('SELECT Model FROM evaluation WHERE Model = {service:String}'),
      nested: reads(
        'SELECT Model FROM evaluation WHERE value IN (SELECT value FROM evaluation WHERE value > {_time_range:Int64})',
      ),
      caller: reads('SELECT Model FROM evaluation WHERE value > {bound:Int64}'),
      deployment: reads('SELECT {_deployment_name:String} AS deployment FROM evaluation'),
    }).toEqual({
      window: false,
      bound: false,
      binding: false,
      nested: false,
      caller: true,
      deployment: true,
    });
  });
});
