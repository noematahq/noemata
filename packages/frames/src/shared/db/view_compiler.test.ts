import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { UndeclaredColumnError } from '@noemata/sql/compile/compile_errors.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { q, type QueryQueryExpressionNode } from '@noemata/sql/query_node.ts';
import {
  TEST_COMPILER_DRIVER,
  discovered,
  unroutedInstance,
  type CompilerFixture,
} from '../testing/compile_view.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { lowerAuthoredExpression } from '../testing/lower_authored_expression.ts';
import {
  buildView,
  tableBinding,
  parameterizedViewOf,
  viewNodeOf,
} from '../testing/view_fixtures.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { NO_INVOCATION_VALUES, viewScope } from '../view/model/view_scope.ts';
import { ParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import {
  createMockDBEngine,
  createPreparingMockDBEngine,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { DBQueryContext, DBQueryFilter } from './frame_runtime.ts';
import { ViewCompiler } from './view_compiler.ts';
import { compileStatement } from './compile_statement.ts';
import { CLOSED_PLAN } from './compiled_plan.ts';
import { InstanceStatement } from './instance_statement.ts';
import type { ViewCompileOptions } from './view_compile_options.ts';
import { InstalledResourcesNode } from './resources/installed_resources_node.ts';

const WINDOW = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) };

const VIEW = buildView({
  tables: {
    spans: tableBinding({ scalars: { Model: "Attributes['model']" }, timestamp: 'Timestamp' }),
  },
});

/** A compiler using the current installed resources for `spans`, and an instance of {@link VIEW}. */
function compilerOver(current: { spans: InstalledResources }): CompilerFixture {
  return {
    compiler: new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered((table) => (table === 'spans' ? current.spans : undefined)),
    ),
    instance: unroutedInstance(VIEW),
  };
}

const query = () => structuredQueryToNode({ select: ['Model'], from: 'spans' });
const context = (): DBQueryContext => ({ timerange: { ...WINDOW }, filters: [] });

/** The SQL text and parameters of `compiled`. */
const sqlOf = (compiled: ReturnType<ViewCompiler['compile']>) =>
  renderCompiledQuery(compiled, TEST_COMPILER_DRIVER.queryDialect);

/** The structural hash, the values and the executed SQL text of the statement that `compiled` composes. */
const composedOf = (compiled: ReturnType<ViewCompiler['compile']>) => {
  using region = ASTRegion.create(false);
  using composed = TEST_COMPILER_DRIVER.queryDialect.ast(compiled.node, {
    region,
    levels: false,
    parameters: compiled.parameters,
    interning: compiled.interning,
  });
  return {
    hash: composed.statement.root.hash,
    values: composed.statement.parameters,
    sql: TEST_COMPILER_DRIVER.queryDialect.print(composed).sql,
  };
};

describe('ViewCompiler.compile', () => {
  it('compiles one query node under two windows to one SQL text, with each window as parameters', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const node = query();
    const first = sqlOf(compiler.compile(instance, node, context()));
    const later = sqlOf(
      compiler.compile(instance, node, {
        ...context(),
        timerange: { start: WINDOW.start + 60_000, end: WINDOW.end + 60_000 },
      }),
    );
    expect({
      sql: later.sql === first.sql,
      first: first.parameters,
      later: later.parameters,
    }).toEqual({
      sql: true,
      first: expect.objectContaining({ _window_start: WINDOW.start, _window_end: WINDOW.end }),
      later: expect.objectContaining({
        _window_start: WINDOW.start + 60_000,
        _window_end: WINDOW.end + 60_000,
      }),
    });
  });

  it('compiles invocations of a template body that differ by their level context to one SQL text', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const template = q.template('select', { level: 'context' }, ({ level }, tq) =>
      tq.select({
        items: [tq.selectStar()],
        from: tq.select({
          items: [tq.selectItem(tq.ident('Model'))],
          from: tq.ident('spans'),
          context: level,
        }),
      }),
    );
    const at = (start: number) =>
      sqlOf(
        compiler.compile(
          instance,
          template.bind({ level: { timerange: { start, end: start + 60_000 } } }),
          context(),
        ),
      );
    const first = at(WINDOW.start);
    const later = at(WINDOW.start + 60_000);
    expect({
      sql: later.sql === first.sql,
      first: first.parameters?.['_window_start_1'],
      later: later.parameters?.['_window_start_1'],
    }).toEqual({ sql: true, first: WINDOW.start, later: WINDOW.start + 60_000 });
  });

  it('compiles a SQL text level that each call lowers from a new expression object to one SQL text', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const at = (start: number) => {
      const window = { start, end: start + 60_000 };
      const lowered = lowerAuthoredExpression(
        { '@expr/query': "SELECT Model FROM spans WHERE Model != ''" },
        { timerange: window, timezone: 'UTC', roundTimerange: false },
        TEST_COMPILER_DRIVER.queryDialect,
      );
      return sqlOf(compiler.compile(instance, lowered.node, { ...context(), timerange: window }));
    };
    const first = at(WINDOW.start);
    const later = at(WINDOW.start + 60_000);
    expect({
      sql: later.sql === first.sql,
      first: first.parameters?.['_window_start'],
      later: later.parameters?.['_window_start'],
    }).toEqual({ sql: true, first: WINDOW.start, later: WINDOW.start + 60_000 });
  });

  it('composes the prepared body of each invocation with its literal slot values at positions, with one structure', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const template = q.template(
      'select',
      { bound: 'number', label: 'string' },
      ({ bound, label }, tq) =>
        tq.select({
          items: [
            tq.selectStar(),
            tq.aliasedSelectItem(tq.selectItem(label), q.uncached.unqualifiedIdentifier('label')),
          ],
          from: tq.ident('evaluation'),
          where: tq.binary(tq.ident('value'), { greater_than: {} }, bound),
        }),
    );
    const at = (bound: number, label: string) =>
      composedOf(
        compiler.compile(
          instance,
          template.bind({ bound: q.uncached.number(bound), label: q.uncached.string(label) }),
          {},
          { relations: new Set(['evaluation']) },
        ),
      );
    const [first, later] = [at(5, 'a'), at(7, 'b')];
    expect({
      sameStructure: first.hash === later.hash,
      values: [first.values, later.values],
      // The literals print as the placeholders of their positions.
      sql: [first.sql, later.sql].map((sql) => sql.slice(sql.indexOf(' AS label'))),
    }).toEqual({
      sameStructure: true,
      // The statement composes over the template's body, so the values take their positions in slot order.
      values: [
        ['5', 'a'],
        ['7', 'b'],
      ],
      sql: [
        ' AS label FROM evaluation WHERE value > {qp0:Float64}',
        ' AS label FROM evaluation WHERE value > {qp0:Float64}',
      ],
    });
  });

  it('compiles statement occurrences that differ only in a literal to one structure', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    // The level reads a view table, so the compile assembles it below the table's CTE.
    const template = q.template('select', { bound: 'number' }, ({ bound }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.ident('ServiceName'))],
        from: tq.ident('spans'),
        where: tq.binary(tq.ident('Duration'), { greater_than: {} }, bound),
      }),
    );
    const at = (bound: number) =>
      composedOf(
        compileStatement(
          compiler,
          instance,
          template.bind({ bound: q.uncached.number(bound) }),
          context(),
          {},
        ).compiled,
      );
    const [first, later] = [at(5), at(7)];
    expect({
      sameStructure: first.hash === later.hash,
      values: [first.values[0], later.values[0]],
    }).toEqual({ sameStructure: true, values: ['5', '7'] });
  });

  it('compiles the same SQL text for a table whose resources were read again with the same content', () => {
    const current = { spans: { ...NO_INSTALLED_RESOURCES } };
    const { compiler, instance } = compilerOver(current);
    const node = query();
    const first = sqlOf(compiler.compile(instance, node, context()));
    current.spans = { ...NO_INSTALLED_RESOURCES };
    expect(sqlOf(compiler.compile(instance, node, context()))).toEqual(first);
  });

  /** A bucketed context over {@link WINDOW} shifted by `shiftMs`, with buckets of `minutes`. */
  const bucketed = (shiftMs: number, minutes: number): DBQueryContext => ({
    timerange: { start: WINDOW.start + shiftMs, end: WINDOW.end + shiftMs },
    resolution: 'low',
    interval: { value: minutes, unit: 'minutes' },
    filters: [],
  });
  const buckets = () =>
    q.uncached.syntax.statement(
      'SELECT _time_bucket, count() AS n FROM spans GROUP BY _time_bucket',
    );

  it('compiles a window one minute later to the same SQL text with the new window as parameters', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const node = buckets();
    const first = sqlOf(compiler.compile(instance, node, bucketed(0, 5)));
    const later = sqlOf(compiler.compile(instance, node, bucketed(60_000, 5)));
    expect({
      sql: later.sql === first.sql,
      first: first.parameters?.['_window_start'],
      later: later.parameters?.['_window_start'],
    }).toEqual({ sql: true, first: WINDOW.start, later: WINDOW.start + 60_000 });
  });

  it('compiles one SQL text for bucket intervals of one unit and binds the bucket count', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const node = buckets();
    const five = sqlOf(compiler.compile(instance, node, bucketed(0, 5)));
    const ten = sqlOf(compiler.compile(instance, node, bucketed(60_000, 10)));
    const hourly = sqlOf(
      compiler.compile(instance, node, {
        ...bucketed(0, 5),
        interval: { value: 1, unit: 'hours' },
      }),
    );
    expect({
      same: ten.sql === five.sql,
      placeholder: five.sql.includes('INTERVAL {_time_bucket_count:UInt32} MINUTE'),
      counts: [five.parameters?.['_time_bucket_count'], ten.parameters?.['_time_bucket_count']],
      // Another unit is another shape, so it compiles another text.
      hourly:
        hourly.sql !== five.sql && hourly.sql.includes('INTERVAL {_time_bucket_count:UInt32} HOUR'),
    }).toEqual({ same: true, placeholder: true, counts: [5, 10], hourly: true });
  });
});

describe('ViewCompiler.compileInstance reads', () => {
  /** Selects from `from`, optionally through a nested query at `level` (the root by default), with a literal limit. */
  const over = (from: string, where: boolean, level = 0) =>
    q
      .template(
        'select',
        { context: 'context', limit: 'number' },
        ({ context: level, limit }, tq) =>
          tq.select({
            items: [tq.selectItem(tq.ident('Model'))],
            from: tq.select({
              items: [tq.selectItem(tq.ident('Model'))],
              from: tq.ident(from),
              ...(where && {
                where: tq.binary(
                  tq.ident('Model'),
                  { equal: {} },
                  tq.placeholder('model', 'string'),
                ),
              }),
              context: level,
            }),
            fetch: { count: limit },
          }),
      )
      .bind({ context: { level }, limit: q.uncached.number(5) });
  const at = (start: number, values?: Record<string, unknown>): DBQueryContext => {
    const root = { timerange: { start, end: start + 60_000 } };
    return { ...root, levels: [root], ...(values && { values }) };
  };
  // A node host keeps the view instance of a route for the runs that read it.
  const instance = unroutedInstance(VIEW);
  const compiler = new ViewCompiler(
    TEST_COMPILER_DRIVER,
    discovered(() => undefined),
  );
  const reads = (
    statement: QueryQueryExpressionNode,
    context: DBQueryContext,
    options: ViewCompileOptions = {},
  ) => compiler.compileInstance(instance, new InstanceStatement(statement), context, options).reads;
  const preparing = createPreparingMockDBEngine(compiler);
  /** The prepared statement of the compile of `statement` under `context`. */
  const prepared = (statement: QueryQueryExpressionNode, context: DBQueryContext) => {
    const compiled = compiler.compileStatement(instance, new InstanceStatement(statement), context);
    return preparing.prepare(compiled, compiled.reads!, instance, new Set());
  };

  it('reuses one view-table plan across window changes without resource matching', () => {
    const engine = createMockDBEngine();
    const statement = over('spans', false);
    const plan = (start: number) =>
      engine.plan(compiler.compileStatement(instance, statement, at(start)), CLOSED_PLAN);
    const first = plan(WINDOW.start);
    const later = plan(WINDOW.start + 60_000);
    expect({
      key: later.statementKey === first.statementKey,
      differing: first.holes
        .flatMap((hole, position) =>
          first.values[position] === later.values[position]
            ? []
            : ['lookup' in hole ? hole.lookup.name : `${Object.keys(hole)[0]}@${position}`],
        )
        .sort(),
    }).toEqual({ key: true, differing: ['_window_end', '_window_start'] });
  });

  it("returns reads naming the root level's values for a tree that reads the root level's window, and the suffixed values of a nested level with a window of its own", () => {
    const root = at(WINDOW.start);
    const later = { timerange: { start: WINDOW.start + 60_000, end: WINDOW.start + 120_000 } };
    const nested = reads(over('spans', false, 1), { ...root, levels: [root, later] });
    expect({
      root: [...(reads(over('spans', false), root)?.rootValues ?? [])].sort(),
      nested: nested === null ? null : [...nested.nested].sort(),
      filtered: reads(
        over('spans', false, 1),
        { ...root, levels: [root, later] },
        { filters: [{ expression: { sql: 'Duration > 1' } }] },
      ),
    }).toEqual({
      root: [
        '_time_end',
        '_time_grain',
        '_time_range',
        '_time_start',
        '_window_end',
        '_window_start',
      ],
      nested: [
        '_time_end_1',
        '_time_grain_1',
        '_time_range_1',
        '_time_start_1',
        '_window_end_1',
        '_window_start_1',
      ],
      filtered: null,
    });
  });

  it("returns the reads of a statement over inline tables, which the statement's own parameters do not change", () => {
    const first = prepared(over('ext', true), at(WINDOW.start, { model: 'a' }));
    const rereads = (context: DBQueryContext, options: ViewCompileOptions = {}) =>
      compiler.rereads(first, instance, context, options);
    const filter = { expression: { sql: 'Duration > 1' } };
    expect({
      later: rereads(at(WINDOW.start + 60_000, { model: 'b' })),
      unbounded: rereads({ levels: [{}] }),
      otherInstance: compiler.rereads(first, unroutedInstance(VIEW), at(WINDOW.start), {}),
      filters: rereads(at(WINDOW.start), { filters: [filter] }),
      ownFilters: rereads({ ...at(WINDOW.start), filters: [filter] }),
    }).toEqual({
      later: true,
      unbounded: false,
      otherInstance: false,
      filters: false,
      ownFilters: false,
    });
  });

  it('returns no reads for a compile with filters', () => {
    const statement = over('ext', false);
    const filters = [{ expression: { sql: 'Duration > 1' } }];
    expect(reads(statement, { ...at(WINDOW.start), filtered: true }, { filters })).toBeNull();
  });
});

describe('ViewCompiler over a view of a frame store', () => {
  it("stores no entry in the store's interning table for the filters of a compile", async () => {
    const fixture = await createFrameFixture({
      '@frames/services/index.frame.json': {
        view: { tables: { spans: { table: { from: 'otel_traces', timestamp: 'Timestamp' } } } },
      },
    });
    const store = fixture.store();
    const { invocation } = await store.resolveRouteView({ frame: { id: 'services', query: {} } });
    const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
    const dialect = store.dialect.query;
    const compiler = new ViewCompiler(
      { ...TEST_COMPILER_DRIVER, queryDialect: dialect },
      discovered(() => undefined),
    );
    const node = structuredQueryToNode({ select: ['SpanName'], from: 'spans' });
    const context: DBQueryContext = { timerange: { ...WINDOW }, filtered: true };
    const compile = (filters: DBQueryFilter[]) =>
      renderCompiledQuery(compiler.compile(instance, node, context, { filters }), dialect);
    const filters = (run: number): DBQueryFilter[] => [
      { expression: { sql: `ServiceName = 'service-${run}'` } },
      { expression: `Duration > ${run}`, tables: ['spans'] },
    ];
    const empty = store.interning.size;
    const first = compile(filters(0));
    // The first compile stored the nodes it combined from the view's nodes.
    const stored = store.interning.size;
    const later = [1, 2, 3].map((run) => compile(filters(run)));
    const texts = new Set(Array.from(store.interning.syntaxes(), (syntax) => syntax.text));
    expect({
      first: stored > empty,
      later: store.interning.size - stored,
      texts: [
        "ServiceName = 'service-0'",
        'ServiceName = {_filter_0_0:String}',
        'Duration > 0',
      ].map((text) => texts.has(text)),
      sql: first.sql,
      values: [first, ...later].map(({ parameters }) => parameters?.['_filter_0_0']),
    }).toEqual({
      first: true,
      later: 0,
      texts: [false, false, false],
      sql:
        'WITH spans AS (SELECT Duration, ServiceName, SpanName, Timestamp FROM otel_traces ' +
        'WHERE ServiceName = {_filter_0_0:String} AND Duration > 0 AND ' +
        '(Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND ' +
        'Timestamp < fromUnixTimestamp64Milli({_window_end:Int64}))) ' +
        'SELECT * FROM (SELECT SpanName FROM spans)',
      values: ['service-0', 'service-1', 'service-2', 'service-3'],
    });
    store.dispose();
  });
});

describe('ViewCompiler over one view instance', () => {
  const view = buildView({
    tables: {
      logs: tableBinding({ table: 'otel_logs', scalars: { Severity: 'SeverityText' } }),
      spans: tableBinding({ table: 'otel_traces', scalars: { Model: "Attributes['model']" } }),
    },
  });
  const instance = unroutedInstance(view);
  /** A compiler whose tables read `nodes`. */
  const compilerOver = (nodes: Record<string, InstalledResourcesNode>) =>
    new ViewCompiler(TEST_COMPILER_DRIVER, (table) => nodes[table]);
  const logs = structuredQueryToNode({ select: ['Severity'], from: 'logs' });
  const spans = structuredQueryToNode({ select: ['Model'], from: 'spans' });

  it('compiles the same SQL text after a rediscovery', () => {
    const nodes = () => ({
      otel_logs: new InstalledResourcesNode(NO_INSTALLED_RESOURCES),
      otel_traces: new InstalledResourcesNode(NO_INSTALLED_RESOURCES),
    });
    const first = compilerOver(nodes());
    const firstSql = [
      sqlOf(first.compile(instance, logs, context())),
      sqlOf(first.compile(instance, spans, context())),
    ];
    const second = compilerOver(nodes());
    const secondSql = [
      sqlOf(second.compile(instance, logs, context())),
      sqlOf(second.compile(instance, spans, context())),
    ];
    expect(secondSql).toEqual(firstSql);
  });
});

describe('ViewCompiler window parameters', () => {
  const view = buildView({
    tables: {
      spans: tableBinding({
        scalars: { Rate: 'count() / (_time_range / 1000)' },
        timestamp: 'Timestamp',
      }),
    },
  });
  const rate = () => structuredQueryToNode({ select: ['Rate'], from: 'spans' });

  const instance = unroutedInstance(view);

  const compiler = new ViewCompiler(
    TEST_COMPILER_DRIVER,
    discovered(() => NO_INSTALLED_RESOURCES),
  );

  /** The rendered SQL and the window parameters of a compile of `query` under `context`. */
  function rendered(compiler: ViewCompiler, context: DBQueryContext, query = rate()) {
    const { sql, parameters = {} } = renderCompiledQuery(
      compiler.compile(instance, query, context),
      TEST_COMPILER_DRIVER.queryDialect,
    );
    return { sql, parameters };
  }

  it("compiles two windows of one context over one table's predicate and scalars, to one SQL text", () => {
    // Two query bodies, so each compile assembles and reads the table.
    const first = rendered(compiler, context());
    const second = rendered(compiler, {
      ...context(),
      timerange: { start: WINDOW.start + 60_000, end: WINDOW.end + 120_000 },
    });
    expect({
      sql: first.sql === second.sql,
      first: first.parameters,
      second: second.parameters,
    }).toEqual({
      sql: true,
      first: {
        _time_range: 86_400_000,
        _window_start: WINDOW.start,
        _window_end: WINDOW.end,
      },
      second: {
        _time_range: 86_460_000,
        _window_start: WINDOW.start + 60_000,
        _window_end: WINDOW.end + 120_000,
      },
    });
    expect(first.sql).toBe(
      'WITH {_time_range:Int64} AS _time_range, count() / (_time_range / 1000) AS Rate, spans AS (SELECT * FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT Rate FROM spans)',
    );
  });

  it('shifts the window parameters of a previous_period context', () => {
    const timerange = { ...WINDOW, comparison: { value: -1, unit: 'days' as const } };
    const current = rendered(compiler, { ...context(), timerange });
    const previous = rendered(compiler, {
      ...context(),
      timerange,
      transform: { shift: 'previous_period' },
    });
    const day = 86_400_000;
    expect({ sql: current.sql === previous.sql, previous: previous.parameters }).toEqual({
      sql: true,
      previous: {
        _time_range: day,
        _window_start: WINDOW.start - day,
        _window_end: WINDOW.end - day,
      },
    });
  });

  it('compiles a nested level with a window transform against one table predicate under every root window', () => {
    const hour = 3_600_000;
    // The level reads the last hour of the root's window, as a burn-rate reading does.
    const lastHour = (root: DBQueryContext) =>
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Rate'))],
          from: q.uncached.ident('spans'),
          context: { ...root, transform: { window: { value: 1, unit: 'hours' } } },
        }),
      });
    const firstRoot = context();
    const secondRoot = {
      ...context(),
      timerange: { start: WINDOW.start + 60_000, end: WINDOW.end + 120_000 },
    };
    const first = rendered(compiler, firstRoot, lastHour(firstRoot));
    const second = rendered(compiler, secondRoot, lastHour(secondRoot));
    expect({
      sql: first.sql === second.sql,
      first: first.parameters,
      second: second.parameters,
    }).toEqual({
      sql: true,
      first: {
        _time_range_1: hour,
        _window_start_1: WINDOW.end - hour,
        _window_end_1: WINDOW.end,
      },
      second: {
        _time_range_1: hour,
        _window_start_1: WINDOW.end + 120_000 - hour,
        _window_end_1: WINDOW.end + 120_000,
      },
    });
    expect(first.sql).toBe(
      'SELECT * FROM (WITH {_time_range_1:Int64} AS _time_range, count() / (_time_range / 1000) AS Rate, spans AS (SELECT * FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_1:Int64})) SELECT * FROM (SELECT Rate FROM spans))',
    );
  });
});

describe('ViewCompiler view relations', () => {
  it('resolves relation-level table names against the physical schema', () => {
    const view = buildView({
      tables: {
        parts: tableBinding({
          table: 'system.parts',
          relation: { query: { from: 'system.parts', where: 'active' } },
        }),
        events: tableBinding({
          table: 'events',
          relation: { unbound_query: { from: 'events', where: 'level > 1' } },
        }),
      },
    });
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const instance = unroutedInstance(view);
    const sql = (from: string) =>
      renderCompiledQuery(
        compiler.compile(instance, structuredQueryToNode({ select: ['*'], from }), context()),
        TEST_COMPILER_DRIVER.queryDialect,
      ).sql;
    expect({ parts: sql('parts'), events: sql('events') }).toEqual({
      parts:
        'WITH parts AS (SELECT * FROM (SELECT * FROM system.parts WHERE active)) SELECT * FROM (SELECT * FROM parts)',
      // The relation reads the physical `events` table inside the `events` CTE.
      events:
        'WITH events AS (SELECT * FROM (SELECT * FROM events WHERE level > 1)) SELECT * FROM (SELECT * FROM events)',
    });
  });
});

describe('ViewCompiler declared tables', () => {
  const view = buildView({
    tables: {
      logs: tableBinding({
        table: 'obs.otel_logs',
        declaredColumns: {
          Timestamp: 'DateTime64(9)',
          Body: 'String',
          'Events.Name': 'Array(String)',
          Level: 'String',
        },
        scalars: { Level: 'upper(SeverityText)', Size: 'length(Body)' },
      }),
      plain: tableBinding({ table: 'otel_traces' }),
    },
  });
  const compiler = new ViewCompiler(
    TEST_COMPILER_DRIVER,
    discovered(() => undefined),
  );
  const instance = unroutedInstance(view);
  const sql = (text: string) =>
    renderCompiledQuery(
      compiler.compile(instance, testDialect.parseOrThrow(q.uncached, text), context()),
      TEST_COMPILER_DRIVER.queryDialect,
    ).sql;
  const failure = (text: string) => {
    try {
      sql(text);
    } catch (error) {
      return UndeclaredColumnError.is(error) ? error.message : error;
    }
    return undefined;
  };

  it('projects the declared columns by name where a table without a declaration projects `*`', () => {
    expect({
      star: sql('SELECT * FROM logs'),
      // `l.Body` is a qualified read, so the level's columns cannot be listed.
      qualified: sql('SELECT l.Body FROM logs AS l'),
      undeclaredTable: sql('SELECT * FROM plain'),
    }).toMatchInlineSnapshot(`
      {
        "qualified": "WITH logs AS (SELECT Timestamp, Body, \`Events.Name\`, Level FROM obs.otel_logs) SELECT * FROM (SELECT l.Body FROM logs AS l)",
        "star": "WITH logs AS (SELECT Timestamp, Body, \`Events.Name\`, upper(SeverityText) AS Level, length(Body) AS Size FROM obs.otel_logs) SELECT * FROM (SELECT * FROM logs)",
        "undeclaredTable": "WITH plain AS (SELECT * FROM otel_traces) SELECT * FROM (SELECT * FROM plain)",
      }
    `);
  });

  it('reads the columns a level names, and refuses a column the declaration does not list', () => {
    expect({
      named: sql('SELECT Body, Size FROM logs'),
      scalarOverUndeclared: failure('SELECT Level FROM logs'),
      undeclared: failure('SELECT Body, TraceId, SpanId FROM logs'),
      undeclaredTable: failure('SELECT TraceId FROM plain'),
    }).toMatchInlineSnapshot(`
      {
        "named": "WITH logs AS (SELECT Body, length(Body) AS Size FROM obs.otel_logs) SELECT * FROM (SELECT Body, Size FROM logs)",
        "scalarOverUndeclared": "The query reads "SeverityText" from the view table "logs", but the \`table\` declaration of "obs.otel_logs" does not list that column. A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
        "undeclared": "The query reads "SpanId", "TraceId" from the view table "logs", but the \`table\` declaration of "obs.otel_logs" does not list those columns. A declared table has the columns of its declaration. Add the columns to the declaration, or read a declared column.",
        "undeclaredTable": undefined,
      }
    `);
  });
});

describe('ViewCompiler subqueries over a table function root', () => {
  it('defines the table and its aggregate scalar in the subquery that reads it', () => {
    const view = buildView({
      tables: {
        numbers: tableBinding({
          table: 'numbers',
          relation: { query: { from: 'numbers(10)' } },
          scalars: { Total: 'sum(number)' },
        }),
      },
    });
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const instance = unroutedInstance(view);
    const sql = sqlOf(
      compiler.compile(
        instance,
        testDialect.parseOrThrow(
          q.uncached,
          'SELECT p.Total FROM (SELECT Total FROM numbers) AS p CROSS JOIN (SELECT 1 AS x) AS o',
        ),
        context(),
      ),
    ).sql;
    expect(sql).toMatchInlineSnapshot(
      `"WITH sum(number) AS Total SELECT * FROM (SELECT p.Total FROM (WITH sum(number) AS Total, numbers AS (SELECT * FROM numbers(10)) SELECT * FROM (SELECT Total FROM numbers)) AS p CROSS JOIN (SELECT 1 AS x) AS o)"`,
    );
  });
});

describe('ViewCompiler table functions', () => {
  it('compiles a table function in from beside a view table', () => {
    const { compiler, instance } = compilerOver({ spans: NO_INSTALLED_RESOURCES });
    const sql = (node: ReturnType<typeof structuredQueryToNode>) =>
      sqlOf(compiler.compile(instance, node, context())).sql;
    expect({
      text: sql(structuredQueryToNode({ select: ['number'], from: 'numbers(10)' })),
      structured: sql(
        structuredQueryToNode({
          select: ['count()'],
          from: {
            table_function: {
              name: 'clusterAllReplicas',
              arguments: [
                "'default'",
                { table_function: { name: 'merge', arguments: ["'system'", "'^query_log$'"] } },
              ],
            },
          },
        }),
      ),
      joined: sql(
        structuredQueryToNode({
          select: ['Model', 'n.number'],
          from: 'spans',
          as: 's',
          cross_join: { from: 'numbers(2)', as: 'n' },
        }),
      ),
    }).toEqual({
      text: 'SELECT number FROM numbers(10)',
      structured:
        "SELECT count() FROM clusterAllReplicas('default', merge('system', '^query_log$'))",
      joined:
        "WITH spans AS (SELECT *, Attributes['model'] AS Model FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT Model, n.number FROM spans AS s CROSS JOIN numbers(2) AS n)",
    });
  });
});

describe('ViewCompiler inline view roots', () => {
  it('reads an inline view at the root of a query level as the call it holds', () => {
    const view = buildView({
      tables: {
        metrics: tableBinding({
          table: 'metrics',
          relation: {
            query: {
              from: { query: { from: "merge('system', '^metric_log$')" } },
              select: ['hostname', 'event_time', "COLUMNS('^ProfileEvent_')"],
            },
          },
        }),
      },
    });
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const instance = unroutedInstance(view);
    expect(compiler.compileTableSchema(instance, 'metrics').sql).toMatchInlineSnapshot(
      `"SELECT * FROM (SELECT hostname, event_time, COLUMNS('^ProfileEvent_') FROM merge('system', '^metric_log$'))"`,
    );
  });
});

describe('ViewCompiler cluster name', () => {
  it('binds the cluster the driver gives for the view’s settings as `_cluster_name`', () => {
    const view = buildView({
      tables: {
        queries: tableBinding({
          table: 'queries',
          relation: {
            query: { from: "clusterAllReplicas(_cluster_name, merge('system', '^query_log$'))" },
          },
        }),
      },
    });
    const driver = {
      ...TEST_COMPILER_DRIVER,
      clusterName: (settings: DeploymentSettings | null) =>
        settings === null ? 'configured' : (settings.db.clickhouse.cluster ?? 'none'),
    };
    const compileWith = (settings: DeploymentSettings | null) => {
      const compiled = sqlOf(
        new ViewCompiler(
          driver,
          discovered(() => undefined),
        ).compile(
          new ViewInstanceNode(
            new ViewInvocationNode(
              new ParameterizedViewNode(
                view.relations,
                view.ancestors,
                view.bindings,
                view.scope,
                viewNodeOf(
                  Array.from(view.relations.values(), (relation) => relation.viewRelation),
                  { settings },
                ),
              ),
              NO_INVOCATION_VALUES,
            ),
            null,
            TEST_NODE_HOST,
          ),
          structuredQueryToNode({ select: ['count()'], from: 'queries' }),
          context(),
        ),
      );
      return { sql: compiled.sql, cluster: compiled.parameters?.['_cluster_name'] };
    };
    const recorded = compileWith({
      db: { clickhouse: { cluster: 'replicas' } },
      collect: { schema: { owner: 'noemata' } },
      integrations: {},
    });
    expect({
      recorded: recorded.cluster,
      withoutSettings: compileWith(null).cluster,
      sql: recorded.sql,
    }).toMatchInlineSnapshot(`
      {
        "recorded": "replicas",
        "sql": "WITH {_cluster_name:String} AS _cluster_name, queries AS (SELECT * FROM clusterAllReplicas(_cluster_name, merge('system', '^query_log$'))) SELECT * FROM (SELECT count() FROM queries)",
        "withoutSettings": "configured",
      }
    `);
  });
});

describe('ViewCompiler.compileTableSchema', () => {
  it('declares window scalars used by a structured from in the table schema query', () => {
    const view = buildView({
      tables: {
        part_events: tableBinding({
          table: 'system.part_log',
          relation: {
            query: {
              from: 'system.part_log',
              left_join: {
                from: {
                  query: {
                    select: ['database', 'count() AS active_parts'],
                    from: 'system.parts',
                    where: 'modification_time >= fromUnixTimestamp64Milli(_time_start)',
                    group_by: ['database'],
                  },
                },
                as: 'ap',
                using: ['database'],
              },
            },
          },
          scalars: { ActiveParts: 'active_parts' },
        }),
      },
    });
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const instance = unroutedInstance(view);
    expect(compiler.compileTableSchema(instance, 'part_events')).toMatchInlineSnapshot(`
      {
        "placeholders": [],
        "sql": "SELECT *, active_parts AS ActiveParts FROM system.part_log LEFT JOIN (WITH 7258118400000 AS _time_start SELECT * FROM (SELECT database, count() AS active_parts FROM system.parts WHERE modification_time >= fromUnixTimestamp64Milli(_time_start) GROUP BY database)) AS ap USING (database)",
      }
    `);
  });

  it('reads a table function root in the schema query and in a reading query', () => {
    const view = buildView({
      tables: {
        queries: tableBinding({
          table: 'queries',
          relation: { query: { from: "merge('system', '^query_log$')" } },
          scalars: { IsSelect: "query_kind = 'Select'" },
          timestamp: 'event_time',
        }),
      },
    });
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const instance = unroutedInstance(view);
    expect({
      schema: compiler.compileTableSchema(instance, 'queries').sql,
      read: sqlOf(
        compiler.compile(
          instance,
          structuredQueryToNode({ select: ['countIf(IsSelect)'], from: 'queries' }),
          context(),
        ),
      ).sql,
    }).toMatchInlineSnapshot(`
      {
        "read": "WITH queries AS (SELECT *, query_kind = 'Select' AS IsSelect FROM merge('system', '^query_log$') WHERE event_time >= fromUnixTimestamp64Milli({_window_start:Int64}) AND event_time < fromUnixTimestamp64Milli({_window_end:Int64}) AND IsSelect) SELECT * FROM (SELECT countIf(IsSelect) FROM queries)",
        "schema": "SELECT *, query_kind = 'Select' AS IsSelect FROM merge('system', '^query_log$')",
      }
    `);
  });

  it('hands the column probe the relation with its levels compiled', () => {
    const view = buildView({
      tables: {
        part_events: tableBinding({
          table: 'system.part_log',
          relation: {
            query: {
              from: 'system.part_log',
              left_join: {
                from: {
                  unbound_query: {
                    select: ['database', 'count() AS active_parts'],
                    from: 'system.parts',
                    where: 'modification_time >= fromUnixTimestamp64Milli(_time_start)',
                    group_by: ['database'],
                  },
                },
                as: 'ap',
                using: ['database'],
              },
            },
          },
        }),
      },
    });
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const instance = unroutedInstance(view);
    const { relation } = compiler.tableSchemaShape(instance, 'part_events');
    expect(
      relation !== undefined && TEST_COMPILER_DRIVER.queryDialect.render(relation).sql,
    ).toContain('WITH 7258118400000 AS _time_start');
  });
});

describe('ViewCompiler over a scoped parameterized view', () => {
  const scope = viewScope(testInterning.cached, {
    params: { ServiceName: { column: 'ServiceName' } },
    bindings: [],
    where: [],
  });
  const view = parameterizedViewOf(
    { spans: { ...tableBinding({ scalars: { Model: "Attributes['model']" } }), table: 'spans' } },
    { scope },
  );
  const route = (service: string) =>
    new ViewInstanceNode(
      new ViewInvocationNode(view, {
        params: { ServiceName: service },
        frameId: `services/${service}`,
        hostFrameId: `services/${service}`,
      }),
      null,
      TEST_NODE_HOST,
    );
  /** One discovery of `spans`, which every plan of the test reads. */
  const resources = discovered(() => NO_INSTALLED_RESOURCES);
  const driver = TEST_COMPILER_DRIVER;
  const node = structuredQueryToNode({ select: ['Model'], from: 'spans' });
  /** The compile of `node` for `service`. */
  const compile = (service: string) =>
    new ViewCompiler(driver, resources).compile(route(service), node, context());

  it('compiles every route of the pattern to one SQL text, with the route value as a parameter', () => {
    const compiles = ['checkout', 'web', 'checkout'].map(compile);
    const sql = compiles.map((compiled) => renderCompiledQuery(compiled, driver.queryDialect).sql);
    expect({
      parameters: compiles.map((compiled) => compiled.parameters['ServiceName']),
      shared: sql.every((text) => text === sql[0]),
      sql: sql[0],
    }).toEqual({
      parameters: ['checkout', 'web', 'checkout'],
      shared: true,
      sql: expect.stringContaining('WHERE ServiceName = {ServiceName:String}'),
    });
  });

  it('adds a false predicate when the table and its scalars lack a route param column', () => {
    /** Returns the `spans` scan predicate for the catalog columns and declared scalars. */
    const where = (columns: string[], scalars: Record<string, string> = {}) => {
      const scoped = parameterizedViewOf(
        { spans: { ...tableBinding({ scalars }), table: 'spans' } },
        { scope },
      );
      const instance = new ViewInstanceNode(
        new ViewInvocationNode(scoped, {
          params: { ServiceName: 'web' },
          frameId: 'services/web',
          hostFrameId: 'services/web',
        }),
        null,
        TEST_NODE_HOST,
      );
      const compiler = new ViewCompiler(
        driver,
        discovered(() => ({ ...NO_INSTALLED_RESOURCES, physicalColumns: new Set(columns) })),
      );
      const { sql } = renderCompiledQuery(
        compiler.compile(
          instance,
          structuredQueryToNode({ select: ['Name'], from: 'spans' }),
          context(),
        ),
        driver.queryDialect,
      );
      return /WHERE (.*?)\) SELECT/.exec(sql)?.[1];
    };
    expect({
      lacking: where(['Name', 'Timestamp']),
      physical: where(['Name', 'ServiceName']),
      scalar: where(['Name'], { ServiceName: "ResourceAttributes['service.name']" }),
      unlisted: where([]),
    }).toEqual({
      lacking: 'false',
      physical: 'ServiceName = {ServiceName:String}',
      scalar: 'ServiceName = {ServiceName:String}',
      unlisted: 'ServiceName = {ServiceName:String}',
    });
  });

  it('decides whether a declared table has a route param column by its declaration', () => {
    /** Returns the `spans` scan predicate for the declared columns and the catalog columns. */
    const where = (declaredColumns: Record<string, string>, columns: string[]) => {
      const scoped = parameterizedViewOf(
        { spans: { ...tableBinding({ declaredColumns }), table: 'spans' } },
        { scope },
      );
      const instance = new ViewInstanceNode(
        new ViewInvocationNode(scoped, {
          params: { ServiceName: 'web' },
          frameId: 'services/web',
          hostFrameId: 'services/web',
        }),
        null,
        TEST_NODE_HOST,
      );
      const compiler = new ViewCompiler(
        driver,
        discovered(() => ({ ...NO_INSTALLED_RESOURCES, physicalColumns: new Set(columns) })),
      );
      const { sql } = renderCompiledQuery(
        compiler.compile(
          instance,
          structuredQueryToNode({ select: ['Name'], from: 'spans' }),
          context(),
        ),
        driver.queryDialect,
      );
      return /WHERE (.*?)\) SELECT/.exec(sql)?.[1];
    };
    expect({
      undeclaredCatalogColumn: where({ Name: 'String' }, ['Name', 'ServiceName']),
      declaredColumn: where({ Name: 'String', ServiceName: 'String' }, ['Name']),
    }).toEqual({
      undeclaredCatalogColumn: 'false',
      declaredColumn: 'ServiceName = {ServiceName:String}',
    });
  });
});
