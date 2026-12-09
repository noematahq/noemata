import { describe, expect, it } from 'vitest';
import { lastValueFrom } from 'rxjs';
import { float64, int32, utf8 } from '@uwdata/flechette';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { q, type QuerySelectListItemNode } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { Table } from '@noemata/table/table.ts';
import { constantSource } from '../blocks/runtime/expressions/expression_source.ts';
import {
  NODE_QUERY_SOURCE,
  NODE_QUERY_SOURCE_RELATION,
  boundStatementQuery,
} from '../blocks/nodes/expressions/query/node_query.ts';
import { createPreparingMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { unroutedInstance, TEST_COMPILER_DRIVER, discovered } from '../testing/compile_view.ts';
import { buildView, tableBinding } from '../testing/view_fixtures.ts';
import { AlertGroupsNode } from '../workflows/detection/alert_groups_node.ts';
import { AlertMachine } from '../workflows/detection/alert_machine.ts';
import { PRIOR_SOURCE } from '../workflows/detection/alert_query.ts';
import { emptyAlertState } from '../workflows/detection/alert_state.ts';
import { ALERT_TEST_COLUMNS } from '../workflows/detection/alert_test_pipeline.ts';
import {
  ALERT_PRESENT_COLUMN,
  alertEnterColumn,
  alertLeaveColumn,
} from '../workflows/detection/alert_columns.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { ViewCompiler } from './view_compiler.ts';
import { CLOSED_PLAN } from './compiled_plan.ts';
import { planSQL } from './engine_plan.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { InstanceStatement } from './instance_statement.ts';
import { PreparedStatement, type OccurrencePlan } from './prepared_statement.ts';
import type { QueryPlan } from './query_plan.ts';
import { UnboundPlaceholderError } from './plan_values_errors.ts';
import type { ViewCompileOptions } from './view_compile_options.ts';

const WINDOW = { start: Date.UTC(2026, 7, 30, 11, 59), end: Date.UTC(2026, 7, 30, 12) };
const AMBIENT = {
  timerange: WINDOW,
  filtered: false,
  timezone: 'UTC',
  now: WINDOW.end,
  roundTimerange: false,
} as const;
/** A view of the test table, so the compiles of the statements are prepared in it. */
const instance = unroutedInstance(buildView({}));
const engine = createPreparingMockDBEngine();
/** The kept statement of `plan`, or `null` for a plan that is not prepared. */
function keptOf(plan: QueryPlan) {
  return plan instanceof PreparedStatement ? plan.kept : null;
}

/** The options of a plan that reads no inline table. */
const NO_OPTIONS: ViewCompileOptions = {};

/** A machine whose transition statement selects every column of the evaluation, kept across runs. */
function keptMachine(): AlertMachine {
  const build = testInterning.cached;
  return new AlertMachine(build, {
    definition: { levels: { warning: { above: 1 } } },
    groups: build.object(AlertGroupsNode, { names: ['service'] }),
    carriedColumns: [],
    evaluationColumns: ALERT_TEST_COLUMNS,
    valueColumn: 'value',
    conditions: {},
    retire: null,
    flags: 'evaluation',
    stepIndex: 0,
    kept: true,
  });
}

/** An evaluation with the machine's columns, its value column of `value`'s type, in `order`. */
function evaluation(value: 'int' | 'float', order: 'service' | 'value'): Table {
  const columns = {
    service: ['checkout', 'cart'],
    value: value === 'int' ? [2, 0] : [2.5, 0.5],
    [ALERT_PRESENT_COLUMN]: [1, 1],
    [alertEnterColumn('critical')]: [0, 0],
    [alertLeaveColumn('critical')]: [1, 1],
    [alertEnterColumn('warning')]: [1, 0],
    [alertLeaveColumn('warning')]: [0, 1],
    [alertEnterColumn('info')]: [0, 0],
    [alertLeaveColumn('info')]: [1, 1],
  };
  const { service, value: values, ...rest } = columns;
  return Table.fromArrays(
    order === 'service' ? { service, value: values, ...rest } : { value: values, service, ...rest },
    { types: { service: utf8(), value: value === 'int' ? int32() : float64() } },
  );
}

/** The options of a plan over the inline tables `tables`, as the query pipeline builds them. */
function inlineOptions(tables: ReadonlyMap<string, Table>): ViewCompileOptions {
  return {
    filters: [],
    relations: new Set(tables.keys()),
  };
}

/** The columns and rows of `table`. */
function serialized(table: Table) {
  return {
    columns: table.toArrow().schema.fields.map((field) => `${field.name}:${field.type.typeId}`),
    rows: table.toRecords(),
  };
}

/** Executes `occurrence` over `tables`. */
async function execute(occurrence: OccurrencePlan, tables: ReadonlyMap<string, Table>) {
  return serialized(
    await lastValueFrom(engine.execute(occurrence.plan, { values: occurrence.values, tables })),
  );
}

/** The result of the statement without its prepared form: compiled and planned for the occurrence alone. */
async function unprepared(
  statement: InstanceStatement,
  context: DBQueryContext,
  tables: ReadonlyMap<string, Table>,
  view: ViewInstanceNode = instance,
) {
  const plan = engine.plan(
    engine.compileStatement(view, statement.query, context, inlineOptions(tables)),
    CLOSED_PLAN,
  );
  return execute({ plan, values: plan.values, positions: null }, tables);
}

/**
 * A statement that selects every column of `__inline_from` and one of its
 * own, with its items as an argument, as an alert projection binds them, so
 * that it compiles against the view rather than as an inline statement.
 */
function selectAll(): InstanceStatement {
  const query = boundStatementQuery();
  const template = q.template(
    'statement',
    { items: { list: 'select_item' }, context: 'context' },
    ({ items, context }, tq) => tq.select({ items, from: NODE_QUERY_SOURCE_RELATION, context }),
  );
  const build = testInterning.cached;
  return new InstanceStatement(
    template.bind({
      items: [build.selectStar(), build.selectItemAs('one', build.number(1))],
      context: query.renderContexts[0],
    }),
  );
}

/** The transition statement of `machine` at the occurrence that ends at `end`, and the root context of its run. */
function transitionAt(machine: AlertMachine, end: number) {
  const run = machine.transition({
    evaluation: expr('@expr/raw', constantSource(null)),
    state: expr('@expr/raw', constantSource(null)),
    occurrence: { ms: end, iso: new Date(end).toISOString() },
    hold: false,
    workflowRef: 'wf',
  });
  const { instanceStatement, context } = run.query.lower(
    run,
    { ...AMBIENT, timerange: { start: end - 60_000, end }, now: end },
    testDialect,
  );
  if (instanceStatement === null) {
    throw new TypeError('A kept machine binds its transition as an instance statement.');
  }
  return { statement: instanceStatement, context };
}

describe('InstanceStatement facts', () => {
  it('reads the tables and free placeholders that an interned query caches for every statement over it', () => {
    using store = q.table();
    const template = q.template('statement', { source: 'relation' }, ({ source }, tq) =>
      tq.select({
        items: [tq.selectStar()],
        from: source,
        where: tq.binary(tq.ident('n'), { greater_than: {} }, tq.placeholder('bound', 'int64')),
      }),
    );
    const query = () => store.cached.bind(template, { source: store.cached.ident('spans') });
    const first = new InstanceStatement(query());
    const second = new InstanceStatement(query());
    const { context } = testDialect;
    expect({
      sharedQuery: first.query === second.query,
      tables: [...first.readTables(context)],
      sharedTables: first.readTables(context) === second.readTables(context),
      placeholders: first.freePlaceholders(testDialect),
      sharedPlaceholders:
        first.freePlaceholders(testDialect) === second.freePlaceholders(testDialect),
    }).toEqual({
      sharedQuery: true,
      tables: ['spans'],
      sharedTables: true,
      placeholders: [{ name: 'bound', type: 'Int64' }],
      sharedPlaceholders: true,
    });
  });
});

describe('InstanceStatement.plan', () => {
  it('runs the second of two instance statements of one root hash after a release that reaches only it', async () => {
    const context: DBQueryContext = { timerange: WINDOW, levels: [{ timerange: WINDOW }] };
    const tables = new Map([[NODE_QUERY_SOURCE, evaluation('int', 'service')]]);
    /** A statement whose own item `<build>.kept_value + 1` is a closed node that `build` interns or not. */
    const statement = (build: typeof q.cached) => {
      const template = q.template(
        'statement',
        { items: { list: 'select_item' }, context: 'context' },
        ({ items, context: rendered }, tq) =>
          tq.select({ items, from: NODE_QUERY_SOURCE_RELATION, context: rendered }),
      );
      return new InstanceStatement(
        template.bind({
          items: [
            build.selectItemAs(
              'kept_next',
              build.binary(build.ident('kept_value'), { add: {} }, build.number(1)),
            ),
          ],
          context: boundStatementQuery().renderContexts[0],
        }),
      );
    };
    const before = new Set(testInterning.nodes());
    // The first statement interns its item, whose kept fragment the shared root references.
    const first = statement(testInterning.cached);
    const firstPlan = first.plan(engine, instance, context, inlineOptions(tables));
    const firstNodes = new Set([...testInterning.nodes()].filter((node) => !before.has(node)));
    // The second statement's item is uncached, so its tree reaches none of the first one's nodes.
    const second = statement(q.uncached);
    const secondPlan = second.plan(engine, instance, context, inlineOptions(tables));
    const kept = keptOf(secondPlan.plan);
    const mark = testInterning.mark();
    // The owner of the first statement is gone; every other entry of the table stays live.
    for (const node of testInterning.nodes()) {
      if (!firstNodes.has(node)) {
        mark.node(node);
      }
    }
    mark.holder(second);
    testInterning.release(mark);
    const remaining = new Set(testInterning.nodes());
    const evaluated = Table.fromArrays({ kept_value: [1, 2] });
    const input = new Map([[NODE_QUERY_SOURCE, evaluated]]);
    expect({
      shared: keptOf(firstPlan.plan) === kept,
      users: kept?.users,
      // The first statement's tree keeps its fragments, which the shared root references.
      firstTreeKept: firstNodes.size > 0 && [...firstNodes].every((node) => remaining.has(node)),
      result: await execute(secondPlan, input),
    }).toEqual({
      shared: true,
      users: 1,
      firstTreeKept: true,
      result: await unprepared(second, context, input),
    });
  });

  it('runs one prepared statement over inline tables whose columns and types differ, as an unprepared plan does', async () => {
    const statement = selectAll();
    const context: DBQueryContext = { timerange: WINDOW, levels: [{ timerange: WINDOW }] };
    const first = new Map([[NODE_QUERY_SOURCE, evaluation('int', 'service')]]);
    const second = new Map([
      [
        NODE_QUERY_SOURCE,
        Table.fromArrays({ flag: [true], name: ['a'] }, { types: { name: utf8() } }),
      ],
    ]);
    const plans = [first, second].map((tables) =>
      statement.plan(engine, instance, context, inlineOptions(tables)),
    );
    const machine = keptMachine();
    const occurrences = [WINDOW.end, WINDOW.end + 60_000].map((end) => transitionAt(machine, end));
    const state = emptyAlertState({ service: utf8() });
    const inputs = [
      new Map([
        [NODE_QUERY_SOURCE, evaluation('int', 'service')],
        [PRIOR_SOURCE, state],
      ]),
      new Map([
        [NODE_QUERY_SOURCE, evaluation('float', 'value')],
        [PRIOR_SOURCE, state],
      ]),
    ];
    const transitions = occurrences.map(({ statement: transition, context: root }, index) =>
      transition.plan(engine, instance, root, inlineOptions(inputs[index]!)),
    );
    expect({
      prepared: [...plans, ...transitions].map(({ plan }) => plan instanceof PreparedStatement),
      shared: [plans[1]!.plan === plans[0]!.plan, transitions[1]!.plan === transitions[0]!.plan],
      selectAll: [await execute(plans[0]!, first), await execute(plans[1]!, second)],
      transitions: [
        await execute(transitions[0]!, inputs[0]!),
        await execute(transitions[1]!, inputs[1]!),
      ],
    }).toEqual({
      prepared: [true, true, true, true],
      shared: [true, true],
      selectAll: [
        await unprepared(statement, context, first),
        await unprepared(statement, context, second),
      ],
      transitions: [
        await unprepared(occurrences[0]!.statement, occurrences[0]!.context, inputs[0]!),
        await unprepared(occurrences[1]!.statement, occurrences[1]!.context, inputs[1]!),
      ],
    });
  });

  it('serves overlapping occurrences each with its own values, and a run that holds a replaced entry finishes on it', async () => {
    const machine = keptMachine();
    const ends = [WINDOW.end, WINDOW.end + 60_000, WINDOW.end + 120_000];
    const occurrences = ends.map((end) => transitionAt(machine, end));
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation('int', 'service')],
      [PRIOR_SOURCE, emptyAlertState({ service: utf8() })],
    ]);
    const other = unroutedInstance(buildView({}));
    const [first, second] = occurrences.map(({ statement, context }) =>
      statement.plan(engine, instance, context, inlineOptions(tables)),
    );
    // A compile against another view instance replaces the entry that the first two hold.
    const replaced = occurrences[2]!.statement.plan(
      engine,
      other,
      occurrences[2]!.context,
      inlineOptions(tables),
    );
    const results = await Promise.all([
      execute(first!, tables),
      execute(second!, tables),
      execute(replaced, tables),
    ]);
    expect({
      sameEntry: first!.plan === second!.plan,
      replaced: replaced.plan !== first!.plan,
      results,
    }).toEqual({
      sameEntry: true,
      replaced: true,
      results: [
        await unprepared(occurrences[0]!.statement, occurrences[0]!.context, tables),
        await unprepared(occurrences[1]!.statement, occurrences[1]!.context, tables),
        await unprepared(occurrences[2]!.statement, occurrences[2]!.context, tables, other),
      ],
    });
  });

  it('releases replaced prepared forms before the table releases them', async () => {
    const { statement, context } = transitionAt(keptMachine(), WINDOW.end);
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation('int', 'service')],
      [PRIOR_SOURCE, emptyAlertState({ service: utf8() })],
    ]);
    const listed = testInterning.keptStatementCount;
    /** Plans the statement against a new view instance, as after a refresh of the resource metadata. */
    const refreshed = (): PreparedStatement => {
      const { plan } = statement.plan(
        engine,
        unroutedInstance(buildView({})),
        context,
        inlineOptions(tables),
      );
      if (!(plan instanceof PreparedStatement)) {
        throw new TypeError('The transition statement is prepared.');
      }
      return plan;
    };
    const replaced = Array.from({ length: 20 }, () => new WeakRef(refreshed()));
    const current = refreshed();
    // A `WeakRef` keeps its target alive until the job that created it ends.
    await new Promise((resolve) => setImmediate(resolve));
    await collectGarbage();
    expect({
      listed: testInterning.keptStatementCount - listed,
      survivors: replaced.filter((entry) => entry.deref() !== undefined).length,
      current: current.live,
    }).toEqual({ listed: 1, survivors: 0, current: true });
  });

  it("throws UnboundPlaceholderError for an occurrence that leaves one of the statement's own parameters without a value", async () => {
    const machine = keptMachine();
    const { statement, context } = transitionAt(machine, WINDOW.end);
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation('int', 'service')],
      [PRIOR_SOURCE, emptyAlertState({ service: utf8() })],
    ]);
    statement.plan(engine, instance, context, inlineOptions(tables));
    const { values: _values, ...withoutValues } = context;
    const occurrence = statement.plan(engine, instance, withoutValues, inlineOptions(tables));
    await expect(execute(occurrence, tables)).rejects.toThrow(UnboundPlaceholderError);
  });

  it('compiles again for an occurrence whose own parameters have other names', async () => {
    const machine = keptMachine();
    const { statement, context } = transitionAt(machine, WINDOW.end);
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation('int', 'service')],
      [PRIOR_SOURCE, emptyAlertState({ service: utf8() })],
    ]);
    const values = context.values ?? {};
    const [name] = Object.keys(values);
    const { [name!]: _missing, ...fewer } = values;
    const contexts: DBQueryContext[] = [
      context,
      { ...context, values: { ...values, extra: 1 } },
      { ...context, values: fewer },
      context,
    ];
    const plans = contexts.map(
      (root) => statement.plan(engine, instance, root, inlineOptions(tables)).plan,
    );
    expect({
      again: plans.slice(1).map((plan, index) => plan === plans[index]),
      result: await execute(
        statement.plan(engine, instance, context, inlineOptions(tables)),
        tables,
      ),
    }).toEqual({
      again: [false, false, false],
      result: await unprepared(statement, context, tables),
    });
  });

  it("fills each occurrence's window values for a view-table read", () => {
    const query = boundStatementQuery();
    const template = q.template(
      'statement',
      { items: { list: 'select_item' }, context: 'context' },
      ({ items, context }, tq) => tq.select({ items, from: tq.ident('spans'), context }),
    );
    const build = testInterning.cached;
    const statement = new InstanceStatement(
      template.bind({
        items: [build.selectItemAs('n', build.call('count', []))],
        context: query.renderContexts[0],
      }),
    );
    const spans = unroutedInstance(
      buildView({ tables: { spans: tableBinding({ timestamp: 'Timestamp' }) } }),
    );
    const at = (offset: number): DBQueryContext => {
      const timerange = { start: WINDOW.start + offset, end: WINDOW.end + offset };
      return { timerange, levels: [{ timerange }] };
    };
    /** The value of each lookup hole of `occurrence`, by name. */
    const byName = ({ plan, values }: OccurrencePlan) =>
      Object.fromEntries(
        plan.holes.flatMap((hole, position) =>
          'lookup' in hole ? [[hole.lookup.name, values[position]]] : [],
        ),
      );
    const contexts = [at(0), at(60_000), at(3_600_000)];
    const occurrences = contexts.map((context) =>
      statement.plan(engine, spans, context, NO_OPTIONS),
    );
    const compiled = contexts.map((context) => {
      const plan = engine.plan(
        engine.compiler.compileStatement(spans, statement.query, context, NO_OPTIONS),
        CLOSED_PLAN,
      );
      return { plan, values: plan.values, positions: null };
    });
    expect({
      prepared: occurrences[0]!.plan instanceof PreparedStatement,
      shared: occurrences.map(({ plan }) => plan === occurrences[0]!.plan),
      sql: planSQL(occurrences[0]!.plan) === planSQL(compiled[0]!.plan),
      values: occurrences.map(byName),
    }).toEqual({
      prepared: true,
      shared: [true, true, true],
      sql: true,
      values: compiled.map(byName),
    });
  });

  it("keeps the values of text that the lexer cannot read, apart from the statement's own parameters", () => {
    const query = boundStatementQuery();
    const template = q.template(
      'statement',
      { items: { list: 'select_item' }, context: 'context' },
      ({ items, context }, tq) => tq.select({ items, from: NODE_QUERY_SOURCE_RELATION, context }),
    );
    const build = testInterning.cached;
    const statement = new InstanceStatement(
      template.bind({
        items: [
          // The text holds `x`, and the statement's own parameter `own` reaches it by name.
          build.selectItem(
            build.syntax.expression({ sql: "f('{x:Int64}' {", parameters: { x: 2 } }),
          ),
        ],
        context: query.renderContexts[0],
      }),
    );
    const tables = new Map([[NODE_QUERY_SOURCE, evaluation('int', 'service')]]);
    const at = (own: number): DBQueryContext => ({
      timerange: WINDOW,
      levels: [{ timerange: WINDOW }],
      values: { own },
    });
    const byName = (occurrence: OccurrencePlan) =>
      Object.fromEntries(
        occurrence.plan.holes.flatMap((hole, position) =>
          'text' in hole ? [[hole.text.name, occurrence.values[position]]] : [],
        ),
      );
    statement.plan(engine, instance, at(1), inlineOptions(tables));
    const prepared = statement.plan(engine, instance, at(5), inlineOptions(tables));
    const plan = engine.plan(
      engine.compileStatement(instance, statement.query, at(5), inlineOptions(tables)),
      CLOSED_PLAN,
    );
    const expected = byName({ plan, values: plan.values, positions: null });
    const values = byName(prepared);
    expect({
      prepared: prepared.plan instanceof PreparedStatement,
      values: Object.fromEntries(Object.keys(expected).map((name) => [name, values[name]])),
    }).toEqual({ prepared: true, values: expected });
  });

  it('prepares a statement over inline tables that names a row-level scalar of a view table it does not read', async () => {
    // `service` is a scalar of `spans`, as `Operation` is of the traces tables of `@opentelemetry`.
    const scalarView = unroutedInstance(
      buildView({
        tables: {
          spans: tableBinding({ scalars: { service: 'SpanService' }, timestamp: 'Timestamp' }),
        },
      }),
    );
    const engine = createPreparingMockDBEngine(
      new ViewCompiler(
        TEST_COMPILER_DRIVER,
        discovered(() => undefined),
      ),
    );
    const machine = keptMachine();
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation('int', 'service')],
      [PRIOR_SOURCE, emptyAlertState({ service: utf8() })],
    ]);
    const [first, second] = [WINDOW.end, WINDOW.end + 60_000].map((end) => {
      const { statement, context } = transitionAt(machine, end);
      return {
        statement,
        context,
        occurrence: statement.plan(engine, scalarView, context, inlineOptions(tables)),
      };
    });
    const sql = planSQL(first!.occurrence.plan);
    expect({
      prepared: first!.occurrence.plan instanceof PreparedStatement,
      shared: second!.occurrence.plan === first!.occurrence.plan,
      readsView: /spans|SpanService/.test(sql),
      result: await execute(second!.occurrence, tables),
    }).toEqual({
      prepared: true,
      shared: true,
      readsView: false,
      result: await unprepared(second!.statement, second!.context, tables, scalarView),
    });
  });
});

describe('InstanceStatement.plan against a fresh compile of each occurrence', () => {
  const build = testInterning.cached;
  /** Selects `items` from `spans`, optionally through a nested select. */
  function overSpans(
    items: readonly QuerySelectListItemNode[],
    nested: boolean,
  ): InstanceStatement {
    const query = boundStatementQuery();
    const template = q.template(
      'statement',
      { items: { list: 'select_item' }, context: 'context', inner: 'context' },
      ({ items, context, inner }, tq) =>
        tq.select({
          items,
          from: nested
            ? tq.select({ items: [tq.selectStar()], from: tq.ident('spans'), context: inner })
            : tq.ident('spans'),
          context,
        }),
    );
    return new InstanceStatement(
      template.bind({ items, context: query.renderContexts[0], inner: { level: 1 } }),
    );
  }
  /** The value of each lookup hole of `occurrence`, by name. */
  const byName = ({ plan, values }: OccurrencePlan) =>
    Object.fromEntries(
      plan.holes.flatMap((hole, position) =>
        'lookup' in hole ? [[hole.lookup.name, values[position]]] : [],
      ),
    );
  /**
   * Compares each occurrence's prepared plan and values with a fresh compile
   * of the same statement and context.
   */
  function againstFresh(
    statement: InstanceStatement,
    view: ViewInstanceNode,
    contexts: readonly DBQueryContext[],
  ) {
    const occurrences = contexts.map((context) =>
      statement.plan(engine, view, context, NO_OPTIONS),
    );
    return {
      shared: occurrences.map(({ plan }) => plan === occurrences[0]!.plan),
      // The index of the first occurrence that planned with each occurrence's plan.
      forms: occurrences.map(({ plan }) => occurrences.findIndex((other) => other.plan === plan)),
      prepared: occurrences.map(({ plan }) => plan instanceof PreparedStatement),
      values: occurrences.map(byName),
      fresh: contexts.map((context) => {
        const plan = engine.plan(
          engine.compiler.compileStatement(view, statement.query, context, NO_OPTIONS),
          CLOSED_PLAN,
        );
        return byName({ plan, values: plan.values, positions: null });
      }),
    };
  }
  const spans = unroutedInstance(
    buildView({ tables: { spans: tableBinding({ timestamp: 'Timestamp' }) } }),
  );
  const window = (offset: number) => ({ start: WINDOW.start + offset, end: WINDOW.end + offset });

  it('fills the bucket interval values of each occurrence', () => {
    const statement = overSpans(
      [
        build.selectItemAs('interval', build.placeholder('_time_interval', 'int64')),
        build.selectItemAs('buckets', build.placeholder('_time_bucket_count', 'int64')),
      ],
      false,
    );
    const at = (offset: number, minutes: number): DBQueryContext => {
      const interval = { value: minutes, unit: 'minutes' as const };
      const level = { timerange: window(offset), resolution: { interval }, interval };
      return { ...level, levels: [level] };
    };
    const result = againstFresh(statement, spans, [at(0, 1), at(60_000, 5), at(120_000, 10)]);
    expect(result.shared).toEqual([true, true, true]);
    expect(result.values).toEqual(result.fresh);
  });

  it('fills the window values of each occurrence under a selected end and a transform', () => {
    const statement = overSpans(
      [
        build.selectItemAs('start', build.placeholder('_time_start', 'int64')),
        build.selectItemAs('end', build.placeholder('_time_end', 'int64')),
        build.selectItemAs('range', build.placeholder('_time_range', 'int64')),
      ],
      false,
    );
    const at = (offset: number, unselected: number, hours: number): DBQueryContext => {
      const timerange = window(offset);
      const level = {
        timerange,
        selectedEnd: timerange.end - unselected,
        transform: { window: { value: hours, unit: 'hours' as const } },
      };
      return { ...level, levels: [level] };
    };
    const result = againstFresh(statement, spans, [
      at(0, 0, 1),
      at(60_000, 30_000, 1),
      at(120_000, 10_000, 2),
    ]);
    expect(result.shared).toEqual([true, true, true]);
    expect(result.values).toEqual(result.fresh);
  });

  it('binds the root level value of a name that an own parameter also holds, as the compile does', () => {
    const statement = overSpans(
      [build.selectItemAs('start', build.placeholder('_time_start', 'int64'))],
      false,
    );
    const at = (offset: number): DBQueryContext => {
      const level = { timerange: window(offset) };
      return { ...level, levels: [level], values: { _time_start: offset + 1 } };
    };
    const result = againstFresh(statement, spans, [at(0), at(60_000)]);
    expect(result.shared).toEqual([true, true]);
    expect(result.values).toEqual(result.fresh);
  });

  it("binds the value of a view's parameter binding over an own parameter of its name, as the compile does", () => {
    const statement = overSpans(
      [build.selectItemAs('model', build.placeholder('model', 'string'))],
      false,
    );
    const bound = unroutedInstance(
      buildView({
        tables: { spans: tableBinding({ timestamp: 'Timestamp' }) },
        bindings: { model: { param: { value: 'bound' } } },
      }),
    );
    const at = (offset: number, model: string): DBQueryContext => {
      const level = { timerange: window(offset) };
      return { ...level, levels: [level], values: { model } };
    };
    const result = againstFresh(statement, bound, [at(0, 'a'), at(60_000, 'b')]);
    expect(result.values).toEqual(result.fresh);
  });

  it("replaces the prepared form once a nested level that read under the root's names reads a window of its own, and binds that window on each later occurrence", () => {
    const statement = overSpans([build.selectItemAs('n', build.call('count', []))], true);
    const at = (offset: number, nested: number): DBQueryContext => {
      const root = { timerange: window(offset) };
      return { ...root, levels: [root, { timerange: window(nested) }] };
    };
    const contexts = [at(0, 0), at(60_000, 60_000), at(120_000, 0), at(180_000, 60_000)];
    const result = againstFresh(statement, spans, contexts);
    expect({
      prepared: result.prepared,
      // The third occurrence prepares the form whose nested level reads `_1` names.
      forms: result.forms,
      nested: result.values.map((values) => values._window_start_1),
    }).toEqual({
      prepared: [true, true, true, true],
      forms: [0, 0, 2, 2],
      nested: [undefined, undefined, window(0).start, window(60_000).start],
    });
    expect(result.values).toEqual(result.fresh);
  });

  it('compiles again for an occurrence whose nested levels of one suffix read different windows', () => {
    const query = boundStatementQuery();
    const template = q.template(
      'statement',
      { context: 'context', outer: 'context', inner: 'context' },
      ({ context, outer, inner }, tq) =>
        tq.select({
          items: [build.selectItemAs('n', build.call('count', []))],
          from: tq.select({
            items: [tq.selectStar()],
            from: tq.select({ items: [tq.selectStar()], from: tq.ident('spans'), context: inner }),
            context: outer,
          }),
          context,
        }),
    );
    const statement = new InstanceStatement(
      template.bind({ context: query.renderContexts[0], outer: { level: 1 }, inner: { level: 2 } }),
    );
    const at = (offset: number, outer: number, inner: number): DBQueryContext => {
      const root = { timerange: window(offset) };
      return {
        ...root,
        levels: [root, { timerange: window(outer) }, { timerange: window(inner) }],
      };
    };
    // The nested levels share the `_1` names while their windows agree.
    const contexts = [at(0, -60_000, -60_000), at(60_000, 0, 0), at(120_000, 0, 60_000)];
    const result = againstFresh(statement, spans, contexts);
    expect({ prepared: result.prepared, forms: result.forms }).toEqual({
      prepared: [true, true, true],
      forms: [0, 0, 2],
    });
    expect(result.values).toEqual(result.fresh);
  });
});
