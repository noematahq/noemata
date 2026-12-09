import { describe, expect, it, vi } from 'vitest';
import { freeNames, levelReferences } from '@noemata/sql/compile/references.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import { QueryTemplateError } from '@noemata/sql/query_template_error.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryNode,
  type QueryRelationNode,
  type QueryRenderOptions,
  type RenderedQuery,
} from '@noemata/sql/query_node.ts';
import { decodeAST } from './ast_encode.ts';
import { SQLParseError } from './parse_error.ts';
import { parse, parseExpression } from './parser.ts';
import { LoweringError } from './lowering_error.ts';
import { scanPlaceholders } from './placeholders.ts';
import { clickhouseDialect } from './dialect.ts';
import { printAST } from './print_ast.ts';
import { renderQueryExpressionNode, renderQueryNode } from './render_query_node.ts';
import { noemataStatements } from './testing/fixtures.ts';
import { withoutSpans } from './testing/without_spans.ts';
import { toQueryExpressionNode, toQueryNode } from './to_query_node.ts';

/** `node` rendered with `options`, or without options. */
function render(node: QueryNode, options?: QueryRenderOptions): RenderedQuery {
  return renderQueryNode(node, options);
}

/** What the renderer returns for `node`, or the message it throws. */
function outcome(node: QueryNode, options?: QueryRenderOptions): RenderedQuery | { error: string } {
  try {
    return render(node, options);
  } catch (error) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}

/** The SQL the renderer writes for `node`, or the message it throws. */
function printed(node: QueryNode, options?: QueryRenderOptions): unknown {
  const result = outcome(node, options);
  return 'sql' in result ? result.sql : result;
}

describe('renderQueryNode', () => {
  const u = q.uncached;
  const [a, b, c] = [u.ident('a'), u.ident('b'), u.ident('c')];

  it('prints each expression kind', () => {
    const lambda = u.syntax.expression('x -> x + 1');
    const cases: Record<string, QueryNode> = {
      aliased: u.syntax.selectItem('a AS b'),
      aliasedItem: u.aliasedSelectItem(
        u.selectItem(u.binary(a, { or: {} }, b)),
        u.unqualifiedIdentifier('x'),
      ),
      star: u.selectStar(u.unqualifiedIdentifier('t')),
      literals: u.call('array', [
        u.number('1.10'),
        u.number(-1),
        u.string("it's"),
        u.bool(true),
        u.null(),
      ]),
      negated: u.unary({ minus: {} }, u.number(-1)),
      negatedSum: u.unary({ minus: {} }, u.binary(a, { add: {} }, b)),
      notChain: u.unary({ not: {} }, u.binary(a, { and: {} }, b)),
      plus: u.unary({ plus: {} }, u.binary(a, { add: {} }, b)),
      precedence: u.binary(u.binary(a, { add: {} }, b), { multiply: {} }, c),
      leftAssociative: u.binary(a, { subtract: {} }, u.binary(b, { subtract: {} }, c)),
      folded: u.binary(u.binary(a, { and: {} }, b), { and: {} }, c),
      nestedRight: u.binary(a, { and: {} }, u.binary(b, { and: {} }, c)),
      concat: u.binary(u.binary(a, { concatenate: {} }, b), { concatenate: {} }, c),
      distinct: u.binary(a, { is_distinct_from: {} }, b),
      orOfAnd: u.binary(u.binary(a, { or: {} }, b), { and: {} }, c),
      textFold: u.binary(u.syntax.expression('a AND b'), { and: {} }, c),
      textOperand: u.binary(u.syntax.expression('a OR b'), { and: {} }, c),
      coalesce: u.coalesce([a, b]),
      case: u.case({ operand: a, branches: [{ when: b, then: c }], else: u.null() }),
      cast: u.cast(u.binary(a, { add: {} }, b), 'int64'),
      interval: u.interval(5, 'minute'),
      intervalPlaceholder: u.intervalPlaceholder('step', 'second'),
      subscript: u.subscript(u.binary(a, { add: {} }, b), u.number(1)),
      row: u.row([a, lambda]),
      single: u.row([lambda]),
      call: u.call(['db', 'fn'], [a]),
      aggregate: u.aggregate(
        'sum',
        { expressions: [a], quantifier: { distinct: {} } },
        { filter: b },
      ),
      count: u.aggregate('count', { star: {} }, { filter: b }),
      quantile: u.aggregate('quantile', { expressions: [a] }, { parameters: [u.number('0.5')] }),
      like: u.like(a, u.string('x%'), { negated: true }),
      in: u.in(a, { values: { expressions: [u.number(1), u.number(2)] } }),
      inOne: u.in(a, { values: { expressions: [lambda] } }, { negated: true }),
      between: u.between(u.binary(a, { and: {} }, b), b, c, { negated: true }),
      isNull: u.isNull(u.binary(a, { add: {} }, b), { negated: true }),
      parameters: u.call('plus', [u.param('n', 1, 'int64'), u.param(undefined, 2, 'int64')]),
      text: u.call('f', [u.syntax.expression({ sql: 'x + {n:Int64}', parameters: { n: 1 } })]),
      unparsed: u.binary(u.syntax.expression('a +'), { add: {} }, b),
      name: u.syntax.name('db.t'),
      placeholder: u.placeholder('p', 'string'),
      selectItem: u.binary(u.syntax.expression('a'), { add: {} }, b),
    };
    const sql = Object.fromEntries(
      Object.entries(cases).map(([name, node]) => [name, printed(node, { parameters: { n: 2 } })]),
    );
    expect(sql).toMatchSnapshot();
  });

  it('prints template invocations and unbound slots', () => {
    const parameter = u.param('n', 1, 'int64');
    const colliding = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, tq.param('n', 2, 'int64')]),
    );
    const twice = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, value]),
    );
    const anonymous = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, tq.param(undefined, 2, 'int64')]),
    );
    const conjunction = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.binary(value, { and: {} }, tq.ident('b')),
    );
    const macro = q.template({ value: 'expression' }, ({ value }, tq) => tq.epochMillis(value));
    const list = q.template({ values: { list: 'expression' } }, ({ values }, tq) =>
      tq.call('tuple', values),
    );
    const unbound = q
      .template({ value: 'expression' }, ({ value }, tq) =>
        tq.binary(value, { add: {} }, tq.number(1)),
      )
      .bind({ value: a });
    if (!QueryInvocationNode.is(unbound)) {
      throw new Error('Expected an invocation');
    }
    expect({
      colliding: printed(colliding.bind({ value: parameter })),
      twice: printed(twice.bind({ value: parameter })),
      anonymous: printed(anonymous.bind({ value: u.param(undefined, 1, 'int64') })),
      conjunction: printed(conjunction.bind({ value: u.binary(a, { and: {} }, c) })),
      macro: printed(macro.bind({ value: a })),
      list: printed(list.bind({ values: [a, u.binary(b, { or: {} }, c)] })),
      outside: printed(unbound.prepared),
    }).toMatchSnapshot();
  });

  it('binds a negative zero apart from a positive zero of the same name', () => {
    const u = q.uncached;
    const divide = (value: number) =>
      u.selectItem(u.binary(u.number(1), { divide: {} }, u.param('z', value, 'float64')));
    const { sql, parameters } = render(
      u.select({ items: [divide(0), divide(-0)], from: u.ident('t') }),
    );
    expect({
      sql,
      positive: Object.is(parameters?.qp0, 0),
      negative: Object.is(parameters?.qp1, -0),
    }).toEqual({
      sql: 'SELECT 1 / {qp0:Float64}, 1 / {qp1:Float64} FROM t',
      positive: true,
      negative: true,
    });
  });

  it('keeps mark characters of a string literal in the printed SQL', () => {
    const u = q.uncached;
    const text = 'a\u00007\u0001b';
    const subquery = u.select({
      items: [u.selectItem(u.string(text))],
      from: u.ident('t'),
      context: { timezone: 'UTC' },
    });
    const node = u.select({
      items: [u.selectStar()],
      from: u.ident('t'),
      where: u.binary(u.ident('s'), { equal: {} }, u.scalarSubquery(subquery)),
    });
    const plain = render(u.select({ items: [u.selectItem(u.string(text))], from: u.ident('t') }));
    const leveled = render(node, { levels: true });
    expect({
      plain: plain.sql.includes(text),
      leveled: leveled.sql.includes(text),
      levels: leveled.levels?.length,
    }).toEqual({ plain: true, leveled: true, levels: 1 });
  });

  it('leaves out an optional clause whose slot is bound to no value', () => {
    const aggregate = q.template(
      {
        filter: { optional: 'expression' },
        parameters: { optional: { list: 'expression' } },
      },
      ({ filter, parameters }, tq) =>
        tq.aggregate('quantile', { expressions: [tq.ident('a')] }, { filter, parameters }),
    );
    const windowed = q.template(
      {
        partition: { optional: { list: 'expression' } },
        order: { optional: { list: 'sort' } },
      },
      ({ partition, order }, tq) =>
        tq.over(
          tq.aggregate('count', { star: {} }),
          tq.windowSpecification({ partition_by: partition, order_by: order }),
        ),
    );
    const ordered = q.template(
      'statement',
      { order: { optional: { list: 'sort' } } },
      ({ order }, tq) =>
        tq.select({ items: [tq.selectStar()], from: tq.ident('t'), order_by: order }),
    );
    const union = q.template(
      'statement',
      { entries: { optional: { list: ['cte', 'cse'] } } },
      ({ entries }, tq) =>
        tq.setOperation({
          with: { entries },
          operator: { union: {} },
          quantifier: { all: {} },
          left: tq.select({ items: [tq.selectStar()], from: tq.ident('t') }),
          right: tq.select({ items: [tq.selectStar()], from: tq.ident('u') }),
        }),
    );
    expect({
      unionAbsent: printed(union.bind({ entries: undefined })),
      unionEmpty: printed(union.bind({ entries: [] })),
      unionPresent: printed(union.bind({ entries: [u.cse(u.unqualifiedIdentifier('x'), a)] })),
      aggregateAbsent: printed(aggregate.bind({ filter: undefined, parameters: undefined })),
      aggregateEmpty: printed(aggregate.bind({ filter: undefined, parameters: [] })),
      aggregatePresent: printed(aggregate.bind({ filter: b, parameters: [u.number(0.5)] })),
      windowAbsent: printed(windowed.bind({ partition: undefined, order: undefined })),
      windowPartitioned: printed(windowed.bind({ partition: [a], order: [] })),
      windowPresent: printed(windowed.bind({ partition: [a], order: [u.sort(b)] })),
      selectAbsent: printed(ordered.bind({ order: undefined })),
      selectEmpty: printed(ordered.bind({ order: [] })),
    }).toEqual({
      unionAbsent: 'SELECT * FROM t UNION ALL SELECT * FROM u',
      unionEmpty: 'SELECT * FROM t UNION ALL SELECT * FROM u',
      unionPresent: {
        error:
          'LoweringError: ClickHouse attaches WITH, ORDER BY and LIMIT to a select, not to a set operation',
      },
      aggregateAbsent: 'quantile(a)',
      aggregateEmpty: 'quantile(a)',
      aggregatePresent: 'quantileIf(0.5)(a, b)',
      windowAbsent: 'count() OVER ()',
      windowPartitioned: 'count() OVER (PARTITION BY a)',
      windowPresent: 'count() OVER (PARTITION BY a ORDER BY b)',
      selectAbsent: 'SELECT * FROM t',
      selectEmpty: 'SELECT * FROM t',
    });
  });

  it('prints statements, levels and windows', () => {
    const t = u.ident('t');
    const select = (where: QueryExpressionNode, context?: { timezone: 'UTC' }) =>
      u.select({ items: [u.selectStar()], from: t, where, ...(context && { context }) });
    const utc = { timezone: 'UTC' as const };
    const window = u.windowSpecification({
      partition_by: [a],
      order_by: [u.sort(b, { direction: { desc: {} } })],
      frame: {
        unit: { rows: {} },
        extent: {
          between: { start: { preceding: { offset: u.number(1) } }, end: { current_row: {} } },
        },
      },
    });
    const level = q.template(
      'statement',
      { predicate: 'expression', window: 'context' },
      ({ predicate, window }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: tq.ident('logs'),
          where: predicate,
          context: window,
        }),
    );
    const ordered = q.template('statement', { order: 'expression' }, ({ order }, tq) =>
      tq.select({ items: [tq.selectStar()], from: tq.ident('t'), order_by: [tq.sort(order)] }),
    );
    const cases: Record<string, [QueryNode, QueryRenderOptions?]> = {
      clauses: [
        u.select({
          with: {
            entries: [
              u.cse(u.unqualifiedIdentifier('x'), u.binary(a, { or: {} }, b)),
              u.cte(u.unqualifiedIdentifier('c'), select(u.param('p', 1, 'int64')), {
                columns: ['k'],
              }),
            ],
          },
          quantifier: { distinct: {} },
          items: [u.selectItem(u.aggregate('count', { star: {} })), u.selectStar()],
          from: t,
          where: u.param('p', 2, 'int64'),
          group_by: u.groupBy([a, b]),
          having: u.binary(u.aggregate('count', { star: {} }), { greater_than: {} }, u.number(1)),
          named_windows: [u.namedWindow(u.unqualifiedIdentifier('w'), window)],
          order_by: [u.sort(a), u.sort(b, { nulls: { first: {} } })],
          fetch: { count: u.param(undefined, 10, 'int64') },
          offset: u.param(undefined, 5, 'int64'),
        }),
      ],
      offsetOnly: [u.select({ items: [u.selectStar()], from: t, offset: 3 })],
      rollup: [
        u.select({
          items: [u.selectStar()],
          from: t,
          group_by: u.groupBy([u.rollup([u.list([a]), u.list([b])])]),
        }),
      ],
      groupingText: [
        u.select({
          items: [u.selectStar()],
          from: t,
          group_by: u.groupBy([u.syntax.groupingElement('CUBE(a, b)')]),
        }),
      ],
      orderByAll: [ordered.bind({ order: u.syntax.expression('ALL') })],
      over: [
        u.select({
          items: [
            u.selectItem(u.over(u.binary(a, { add: {} }, b), window)),
            u.selectItem(
              u.over(
                u.aggregate('sum', { expressions: [a] }),
                u.windowReference(u.unqualifiedIdentifier('w')),
              ),
            ),
            u.selectItem(u.over(u.syntax.expression('a + b'), window)),
          ],
          from: t,
        }),
      ],
      subqueries: [
        u.select({
          items: [
            u.selectItem(u.scalarSubquery(select(a))),
            u.selectItem(u.call('exists', [u.scalarSubquery(select(b))])),
            u.selectItem(u.in(a, { subquery: select(c) })),
            u.selectItem(u.call('view', [u.scalarSubquery(select(c))])),
          ],
        }),
      ],
      union: [
        u.setOperation({
          operator: { union: {} },
          quantifier: { all: {} },
          left: u.setOperation({ operator: { union: {} }, left: select(a, utc), right: select(b) }),
          right: u.setOperation({
            operator: { except: {} },
            left: select(b, utc),
            right: select(c),
          }),
        }),
        { levels: true },
      ],
      levels: [
        u.select({
          items: [u.selectItem(u.scalarSubquery(select(u.param('q', 'x', 'string'), utc)))],
          from: t,
          context: utc,
        }),
        { levels: true },
      ],
      template: [
        level.bind({ predicate: u.param('n', 1, 'int64'), window: utc }),
        { levels: true },
      ],
      text: [
        u.syntax.statement({ sql: 'SELECT {n:Int64} FROM t', parameters: { n: 1 } }),
        { levels: true },
      ],
      unparsed: [u.syntax.statement('SELECT FROM WHERE {x:String}')],
      refused: [
        u.setOperation({
          operator: { union: {} },
          left: select(a),
          right: select(b),
          order_by: [u.sort(a)],
        }),
      ],
    };
    const results = Object.fromEntries(
      Object.entries(cases).map(([name, [node, options]]) => [name, outcome(node, options)]),
    );
    expect(results).toMatchSnapshot();
  });

  it("prints a level's placeholders under the names its parameter scope gives them", () => {
    const t = u.ident('t');
    const ts = u.ident('ts');
    const scoped = u.select({
      items: [
        u.selectItem(u.syntax.expression('x = {_n:String}')),
        u.selectItem(u.call('toStartOfInterval', [ts, u.intervalPlaceholder('_count', 'minute')])),
        u.selectItem(u.placeholder('_deployment_name', 'string')),
      ],
      // A subquery level inherits the scope of the level around it.
      from: u.select({
        items: [u.selectStar()],
        from: t,
        where: u.binary(ts, { equal: {} }, u.placeholder('_window_start', 'int64')),
      }),
      context: { parameters: { suffix: '_1', names: ['_window_start', '_n', '_count'] } },
    });
    const root = u.select({
      items: [u.selectItem(u.placeholder('_window_start', 'int64'))],
      from: scoped,
    });
    const result = outcome(root, { levels: true });
    expect('sql' in result ? { sql: result.sql, levels: result.levels } : result).toEqual({
      sql:
        'SELECT {_window_start:Int64} FROM (' +
        'SELECT x = {_n_1:String}, toStartOfInterval(ts, INTERVAL {_count_1:UInt32} MINUTE), ' +
        '{_deployment_name:String} FROM (SELECT * FROM t WHERE ts = {_window_start_1:Int64}))',
      // The report leaves out the scope, whose names the text holds.
      levels: [{ context: {}, kind: 'select', offset: 35 }],
    });
  });

  it('prints relations, aliases and joins', () => {
    const t = u.ident('t');
    const name = (text: string) => u.unqualifiedIdentifier(text);
    const derived = u.select({ items: [u.selectStar()], from: t });
    const join = (left: QueryNode, right: QueryNode) =>
      u.join({
        left: { left, right, condition: { on: u.binary(a, { equal: {} }, b) } },
      } as never);
    const relations: Record<string, QueryNode> = {
      table: t,
      aliasedTable: u.aliasedRelation(t, name('x'), ['k']),
      // An enclosing alias replaces the inner one.
      reAliased: u.aliasedRelation(u.aliasedRelation(t, name('x'), ['k']) as never, name('y')),
      tableFunction: u.aliasedRelation(u.tableFunction('numbers', [u.number(10)]), name('n')),
      view: u.tableFunction('view', [u.scalarSubquery(derived)]),
      derived: u.aliasedRelation(derived, name('d')),
      aliasedJoin: u.aliasedRelation(join(t, derived), name('j')),
      subqueries: join(derived, u.aliasedRelation(join(derived, derived), name('__subquery_1'))),
      nested: join(t, join(derived, t)),
      cross: u.join({ cross: { left: derived, right: u.syntax.relation('(SELECT 1)') } }),
      using: u.join({
        inner: { left: t, right: u.ident('s'), condition: { using: { columns: ['k'] } } },
      }),
      textRelation: u.aliasedRelation(u.syntax.relation('db.t FINAL'), name('x')),
      textJoin: u.aliasedRelation(
        q.uncached.syntax.fromClause('a JOIN b USING (k)') as never,
        name('x'),
      ),
      textName: u.aliasedRelation(u.syntax.name('db.t'), name('x')),
      textStatement: u.aliasedRelation(u.syntax.statement('SELECT 1'), name('x')),
    };
    const sql = Object.fromEntries(
      Object.entries(relations).map(([key, relation]) => [
        key,
        [
          printed(relation),
          printed(u.select({ items: [u.selectStar()], from: relation as QueryRelationNode })),
        ],
      ]),
    );
    expect(sql).toMatchSnapshot();
  });

  it('holds no alias for an unaliased derived join operand, which each print names alike', () => {
    const derived = u.select({ items: [u.selectStar()], from: u.ident('t') });
    const taken = u.aliasedRelation(u.ident('s'), u.unqualifiedIdentifier('__subquery_1'));
    const statement = u.select({
      items: [u.selectStar()],
      from: u.join({
        cross: { left: u.join({ cross: { left: derived, right: taken } }), right: derived },
      }),
    });
    using region = ASTRegion.create(false);
    using composed = clickhouseDialect.ast(statement, {
      region,
      levels: false,
      parameters: undefined,
      interning: q.process,
    });
    const tree = withoutSpans(
      decodeAST(composed.statement.root, composed.statement.regions),
    ) as unknown as {
      select: { from: { join: { left: { join: Record<string, unknown> }; right: unknown } } };
    };
    const outer = tree.select.from.join;
    expect({
      first: printAST(composed.statement, { pretty: false }).sql,
      second: printAST(composed.statement, { pretty: false }).sql,
      operands: [outer.left.join.left, outer.right],
      names: [
        outer.left.join.names_subqueries,
        (outer as Record<string, unknown>).names_subqueries,
      ],
    }).toEqual({
      first:
        'SELECT * FROM (SELECT * FROM t) AS __subquery_2 CROSS JOIN s AS __subquery_1 CROSS JOIN (SELECT * FROM t) AS __subquery_3',
      second:
        'SELECT * FROM (SELECT * FROM t) AS __subquery_2 CROSS JOIN s AS __subquery_1 CROSS JOIN (SELECT * FROM t) AS __subquery_3',
      operands: [
        { derived: { query: expect.anything() } },
        { derived: { query: expect.anything() } },
      ],
      names: [true, true],
    });
  });

  it('refuses a joined derived table with FINAL or SAMPLE and no alias', () => {
    // Naming the operand would print `(SELECT 1 AS k) AS __subquery_1 FINAL`, which
    // ClickHouse rejects: FINAL and SAMPLE are not supported for a subquery.
    for (const relation of ['(SELECT 1 AS k) FINAL', '(SELECT 1 AS k) SAMPLE 0.1']) {
      const from = u.join({ cross: { left: u.ident('t'), right: u.syntax.relation(relation) } });
      expect(() => render(u.select({ items: [u.selectStar()], from }))).toThrow(
        'a joined derived table with FINAL or SAMPLE needs an alias',
      );
    }
  });

  it('prints a literal node, quoting a string from its value', () => {
    const node = q.uncached.call('array', [
      q.uncached.number('1.10'),
      q.uncached.string("it's a \\ path"),
      q.uncached.bool(false),
      q.uncached.null(),
    ]);
    const { sql } = renderQueryExpressionNode(node);
    expect(sql).toBe("array(1.10, 'it\\'s a \\\\ path', false, NULL)");
    expect(toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node).toEqual(node);
  });

  it('expands a macro from its operands under every level context', () => {
    const { sql } = render(
      q.uncached.select({
        context: {
          timezone: 'UTC',
          timerange: { start: 0, end: 3_600_000 },
          resolution: { interval: { value: 1, unit: 'hours' } },
        },
        items: [
          q.uncached.selectItem(q.uncached.timeInterval(q.uncached.number(3_600_000))),
          q.uncached.selectItem(
            q.uncached.scalarSubquery(
              q.uncached.select({
                context: { resolution: { interval: { value: 5, unit: 'minutes' } } },
                items: [q.uncached.selectItem(q.uncached.timeInterval(q.uncached.number(300_000)))],
              }),
            ),
          ),
        ],
      }),
    );
    expect(sql).toBe('SELECT 3600000, (SELECT 300000)');
  });

  it('prints structural nodes in the syntax that spells them', () => {
    const { sql, parameters } = render(
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('c'),
              q.uncached.select({
                items: [q.uncached.selectItem(q.uncached.syntax.expression('1'))],
              }),
            ),
          ],
        },
        quantifier: { distinct: {} },
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(
              q.uncached.aggregate(
                'sum',
                { expressions: [q.uncached.ident('b')] },
                { filter: q.uncached.ident('f') },
              ),
            ),
            q.uncached.unqualifiedIdentifier('s'),
          ),
          q.uncached.selectStar(q.uncached.ident('t')),
          q.uncached.selectItem(
            q.uncached.case({
              operand: q.uncached.ident('x'),
              branches: [
                {
                  when: q.uncached.syntax.expression('1'),
                  then: q.uncached.syntax.expression('2'),
                },
              ],
              else: q.uncached.syntax.expression('3'),
            }),
          ),
          q.uncached.selectItem(q.uncached.cast(q.uncached.ident('v'), 'datetime64')),
          q.uncached.selectItem(q.uncached.interval(1, 'day')),
          q.uncached.selectItem(
            q.uncached.over(
              q.uncached.call('row_number'),
              q.uncached.windowSpecification({
                order_by: [q.uncached.sort(q.uncached.ident('o'))],
              }),
            ),
          ),
        ],
        from: q.uncached.join({
          left: {
            left: q.uncached.aliasedRelation(
              q.uncached.ident(['db', 't']),
              q.uncached.unqualifiedIdentifier('t'),
            ),
            right: q.uncached.select({
              items: [q.uncached.selectItem(q.uncached.syntax.expression('2'))],
            }),
            condition: { using: { columns: ['id'] } },
          },
        }),
        where: q.uncached.binary(
          q.uncached.binary(
            q.uncached.ident('a'),
            { greater_than: {} },
            q.uncached.param('lo', 1, 'int64'),
          ),
          { and: {} },
          q.uncached.in(
            q.uncached.ident('k'),
            { values: { expressions: [q.uncached.param('k', 'x', 'string')] } },
            { negated: true },
          ),
        ),
        group_by: [q.uncached.rollup([q.uncached.ident('a'), q.uncached.ident('b')])],
        order_by: [
          q.uncached.sort(q.uncached.ident('s'), { direction: { desc: {} }, nulls: { first: {} } }),
        ],
        offset: 5,
        fetch: { count: q.uncached.param('n', 10, 'uint64') },
      }),
    );
    expect(sql).toBe(
      'WITH c AS (SELECT 1) SELECT DISTINCT sumIf(b, f) AS s, t.*, CASE x WHEN 1 THEN 2 ELSE 3 END, CAST(v AS DateTime64(3)), INTERVAL 1 DAY, row_number() OVER (ORDER BY o) FROM db.t AS t LEFT JOIN (SELECT 2) AS __subquery_1 USING (id) WHERE a > {qp0:Int64} AND k NOT IN ({qp1:String}) GROUP BY a, b WITH ROLLUP ORDER BY s DESC NULLS FIRST LIMIT 5, {qp2:UInt64}',
    );
    expect(parameters).toEqual({ qp0: 1, qp1: 'x', qp2: 10 });
  });

  it('spells the null-safe comparisons in a join condition', () => {
    const { sql } = render(
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.join({
          full: {
            left: q.uncached.aliasedRelation(
              q.uncached.ident('l'),
              q.uncached.unqualifiedIdentifier('l'),
            ),
            right: q.uncached.aliasedRelation(
              q.uncached.ident('r'),
              q.uncached.unqualifiedIdentifier('r'),
            ),
            condition: {
              on: q.uncached.binary(
                q.uncached.binary(
                  q.uncached.ident(['l', 'k']),
                  { is_not_distinct_from: {} },
                  q.uncached.ident(['r', 'k']),
                ),
                { and: {} },
                q.uncached.binary(
                  q.uncached.ident(['l', 'v']),
                  { is_distinct_from: {} },
                  q.uncached.ident(['r', 'v']),
                ),
              ),
            },
          },
        }),
      }),
    );
    expect(sql).toBe(
      'SELECT * FROM l AS l FULL JOIN r AS r ON l.k IS NOT DISTINCT FROM r.k AND l.v IS DISTINCT FROM r.v',
    );
  });

  it('aliases a joined subquery, keeping each generated name unique across the join tree', () => {
    const subquery = (value: string) =>
      q.uncached.select({ items: [q.uncached.selectItem(q.uncached.syntax.expression(value))] });
    const { sql } = render(
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.join({
          left: {
            left: q.uncached.join({
              inner: {
                left: subquery('1 AS k'),
                right: q.uncached.aliasedRelation(
                  q.uncached.ident('t'),
                  q.uncached.unqualifiedIdentifier('__subquery_2'),
                ),
                condition: { using: { columns: ['k'] } },
              },
            }),
            right: subquery('2 AS k'),
            condition: { using: { columns: ['k'] } },
          },
        }),
      }),
    );
    expect(sql).toBe(
      'SELECT * FROM (SELECT 1 AS k) AS __subquery_1 INNER JOIN t AS __subquery_2 USING (k) LEFT JOIN (SELECT 2 AS k) AS __subquery_3 USING (k)',
    );
  });

  it('parses textual nodes in the position they occupy', () => {
    const { sql, parameters } = render(
      q.uncached.select({
        items: [q.uncached.syntax.selectItem('a + 1 AS b')],
        from: q.uncached.syntax.relation('t FINAL'),
        where: q.uncached.syntax.expression({
          sql: 'c = {c:String} AND d IN ({d:Array(String)})',
          parameters: { c: 'v', d: ['1'] },
        }),
      }),
    );
    expect(withoutSpans(parse(sql))).toEqual(
      withoutSpans(
        parse(
          'SELECT a + 1 AS b FROM t FINAL WHERE c = {qp0:String} AND d IN ({qp1:Array(String)})',
        ),
      ),
    );
    expect(parameters).toEqual({ qp0: 'v', qp1: ['1'] });
  });

  it('gives each value of a text leaf its own position, whatever its name', () => {
    expect(
      renderQueryExpressionNode(
        q.uncached.binary(
          q.uncached.syntax.expression({ sql: '{p:String}', parameters: { p: 'first' } }),
          { equal: {} },
          q.uncached.syntax.expression({ sql: '{p:String}', parameters: { p: 'second' } }),
        ),
      ),
    ).toEqual({
      sql: '{qp0:String} = {qp1:String}',
      parameters: { qp0: 'first', qp1: 'second' },
    });
    expect(
      renderQueryExpressionNode(
        q.uncached.binary(
          q.uncached.param(undefined, 1, 'int32'),
          { add: {} },
          q.uncached.param('', 2, 'int32'),
        ),
      ).parameters,
    ).toEqual({
      qp0: 1,
      qp1: 2,
    });
  });

  it('names a bound param by its position and leaves a name bound beside the tree to its placeholder', () => {
    const child = q.uncached.call('plus', [
      q.uncached.ident('a'),
      q.uncached.param('start', 2000, 'int64'),
    ]);
    const tuple = (start: QueryExpressionNode) =>
      render(
        q.uncached.call('tuple', [start, q.uncached.syntax.expression('{start:Int64}'), child]),
        {
          parameters: { start: 1000 },
        },
      );
    expect({
      other: tuple(q.uncached.param('start', 2000, 'int64')),
      same: tuple(q.uncached.param('start', 1000, 'int64')),
    }).toEqual({
      other: {
        sql: 'tuple({qp0:Int64}, {start:Int64}, plus(a, {qp1:Int64}))',
        parameters: { qp0: 2000, qp1: 2000 },
      },
      // A tree value equal to the value beside the tree takes a position too.
      same: {
        sql: 'tuple({qp0:Int64}, {start:Int64}, plus(a, {qp1:Int64}))',
        parameters: { qp0: 1000, qp1: 2000 },
      },
    });
  });

  it('numbers named and unnamed placeholders by position in binding order', () => {
    const offset = (value: number) => q.uncached.param('offset', value, 'int64');
    const source = q.uncached.ident('ts');
    const windowed = (start: number, end: number) =>
      q.uncached.call('and', [
        q.uncached.timerange(
          source,
          q.uncached.param('start', start, 'int64'),
          q.uncached.param('end', end, 'int64'),
        ),
        q.uncached.call('greater', [source, q.uncached.number(0)]),
      ]);
    expect({
      repeated: renderQueryExpressionNode(
        q.uncached.call('tuple', [
          offset(2),
          q.uncached.call('plus', [q.uncached.ident('a'), offset(1)]),
          q.uncached.param(undefined, 3, 'int64'),
          q.uncached.call('minus', [q.uncached.ident('b'), offset(1)]),
        ]),
      ),
      numbered: renderQueryExpressionNode(
        q.uncached.call('tuple', [
          q.uncached.call('plus', [q.uncached.ident('a'), q.uncached.param(undefined, 1, 'int64')]),
          q.uncached.param(undefined, 2, 'int64'),
        ]),
      ),
      windows: renderQueryExpressionNode(
        q.uncached.call('tuple', [windowed(0, 1000), windowed(1000, 2000)]),
      ),
      timestamp: renderQueryExpressionNode(q.uncached.timestamp(source, q.uncached.string('UTC')))
        .sql,
      interval: renderQueryExpressionNode(q.uncached.timeInterval(q.uncached.number(60_000))).sql,
      bucket: renderQueryExpressionNode(
        q.uncached.timeBucket(source, q.uncached.interval(1, 'hour'), q.uncached.string('UTC')),
      ).sql,
    }).toEqual({
      repeated: {
        sql: 'tuple({qp0:Int64}, plus(a, {qp1:Int64}), {qp2:Int64}, minus(b, {qp3:Int64}))',
        parameters: { qp0: 2, qp1: 1, qp2: 3, qp3: 1 },
      },
      numbered: {
        sql: 'tuple(plus(a, {qp0:Int64}), {qp1:Int64})',
        parameters: { qp0: 1, qp1: 2 },
      },
      windows: {
        sql: 'tuple(and(ts >= fromUnixTimestamp64Milli({qp0:Int64}) AND ts < fromUnixTimestamp64Milli({qp1:Int64}), greater(ts, 0)), and(ts >= fromUnixTimestamp64Milli({qp2:Int64}) AND ts < fromUnixTimestamp64Milli({qp3:Int64}), greater(ts, 0)))',
        parameters: { qp0: 0, qp1: 1000, qp2: 1000, qp3: 2000 },
      },
      timestamp: "toDateTime64(ts, 3, 'UTC')",
      interval: '60000',
      bucket: "toDateTime64(toStartOfInterval(ts, INTERVAL 1 HOUR, 'UTC'), 3, 'UTC')",
    });
  });

  it('reports a level nested inside an expression', () => {
    const nested = q.uncached.scalarSubquery(
      q.uncached.select({
        context: { timerange: { start: 0, end: 60_000 }, resolution: 'high' },
        items: [q.uncached.selectItem(q.uncached.number(1))],
      }),
    );
    const query = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.call('abs', [nested]))],
    });
    expect(render(query, { levels: true }).levels).toEqual([
      {
        offset: 12,
        kind: 'select',
        context: { timerange: { start: 0, end: 60_000 }, resolution: 'high' },
      },
    ]);
  });

  it('records each placeholder at the offsets a scan finds', () => {
    const statement = (sql: string) => render(q.uncached.syntax.statement(sql));
    const where = (sql: string) =>
      render(
        q.uncached.select({
          items: [q.uncached.syntax.selectItem('{a:Int64}')],
          from: q.uncached.ident('t'),
          where: q.uncached.syntax.expression(sql),
        }),
      );
    const placed = statement(
      "SELECT {a:String}, count() FROM t WHERE s IN {b:Array(String)} AND d > {c:DateTime64(3, 'UTC')} LIMIT {a:String}",
    );
    const literal = where("x = {b:String} AND y = '{c:String}'");
    expect({
      placed: placed.placeholders?.map(({ name }) => name),
      scanned: placed.placeholders === undefined ? [] : scanPlaceholders(placed.sql),
      literal: literal.placeholders?.map(({ name }) => name),
      // Text printed as written holds a brace that is no placeholder the lexer finds.
      unterminated: where("x = 'unterminated {b:String}"),
      // The text holds a mark character.
      marked: statement("SELECT '\u0002{a:String}\u0003', {b:String}"),
      none: statement('SELECT 1'),
    }).toEqual({
      placed: ['a', 'b', 'c', 'a'],
      scanned: placed.placeholders,
      literal: ['a', 'b'],
      unterminated: {
        sql: "SELECT {a:Int64} FROM t WHERE x = 'unterminated {b:String}",
      },
      marked: { sql: "SELECT '\u0002{a:String}\u0003', {b:String}" },
      none: { sql: 'SELECT 1', placeholders: [] },
    });
  });

  it('prints a set operation as a flat chain', () => {
    const { sql } = render(
      q.uncached.setOperation({
        left: q.uncached.setOperation({
          left: q.uncached.select({
            items: [q.uncached.selectItem(q.uncached.syntax.expression('1'))],
          }),
          operator: { union: {} },
          quantifier: { all: {} },
          right: q.uncached.select({
            items: [q.uncached.selectItem(q.uncached.syntax.expression('2'))],
          }),
        }),
        operator: { except: {} },
        right: q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.syntax.expression('3'))],
        }),
      }),
    );
    expect(sql).toBe('SELECT 1 UNION ALL SELECT 2 EXCEPT SELECT 3');
  });

  it('refuses what ClickHouse cannot express', () => {
    expect(() =>
      renderQueryExpressionNode(
        q.uncached.like(q.uncached.ident('a'), q.uncached.syntax.expression("'b'"), {
          escape: q.uncached.syntax.expression("'\\\\'"),
        }),
      ),
    ).toThrowError(LoweringError);
    expect(() => render(q.uncached.values([[q.uncached.syntax.expression('1')]]))).toThrowError(
      'ClickHouse has no VALUES query',
    );
  });

  it('prints a wrapped expression from its structure, whatever dialect wrote it', () => {
    const equal = q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number('1'));
    const spelled = q.uncached.native(equal, 'clickhouse');
    const sql = (node: QueryExpressionNode) =>
      render(q.uncached.select({ items: [q.uncached.selectItem(node)] })).sql;
    expect(sql(spelled)).toBe('SELECT a = 1');
    expect(sql(equal)).toBe('SELECT a = 1');
    expect(sql(q.uncached.native(equal, 'duckdb'))).toBe('SELECT a = 1');
    // The structure binds placeholders by position.
    const bound = q.uncached.binary(
      q.uncached.ident('a'),
      { equal: {} },
      q.uncached.param('p', 1, 'int32'),
    );
    expect(sql(q.uncached.native(bound, 'clickhouse'))).toBe('SELECT a = {qp0:Int32}');
  });

  it('returns one cached native node for every spelling of an expression and prints its structure', () => {
    const equal = q.cached.binary(
      q.cached.ident('first_form_test'),
      { equal: {} },
      q.cached.number('1'),
    );
    const sql = (node: QueryExpressionNode) =>
      render(q.uncached.select({ items: [q.uncached.selectItem(node)] })).sql;
    const first = q.cached.native(equal, 'clickhouse');
    // Reading the expression in its function spelling, at another source offset, returns the cached node.
    const read = toQueryExpressionNode(parseExpression('  equals(first_form_test, 1)'), {
      build: q.cached,
    }).node;
    expect({
      first: sql(first),
      sameNode: read === first,
    }).toEqual({
      first: 'SELECT first_form_test = 1',
      sameNode: true,
    });
  });

  it.each([
    'WITH c AS MATERIALIZED (SELECT 1 AS x) SELECT x FROM c',
    'WITH c (x) AS MATERIALIZED (SELECT 1), d AS (SELECT x FROM c) SELECT x FROM d',
  ])('prints %s back unchanged after a reduce', (sql) => {
    expect(render(toQueryNode(parse(sql), { build: q.cached }).node).sql).toBe(sql);
  });

  it('prints every statement Noemata generates in a form that reads back as the same tree', () => {
    let checked = 0;
    for (const sql of noemataStatements()) {
      let ast;
      try {
        ast = parse(sql);
      } catch (error) {
        if (!SQLParseError.is(error)) {
          throw error;
        }
        continue;
      }
      // Spelled forms may print differently from the source. The printed text
      // must parse to the same structure and print identically again.
      const node = toQueryNode(ast, { build: q.cached }).node;
      const printed = render(node, { levels: true }).sql;
      const reread = toQueryNode(parse(printed), { build: q.cached }).node;
      expect({
        printed,
        key: reread.structuralKey,
        reprinted: render(reread).sql,
      }).toEqual({ printed, key: node.structuralKey, reprinted: printed });
      checked++;
    }
    expect(checked).toBe(1599);
  });
});

describe('template invocations', () => {
  const window = { timezone: 'UTC' as const, timerange: { start: 0, end: 60_000 } };
  const level = q.template(
    'statement',
    { source: 'relation', predicate: 'expression', window: 'context' },
    ({ source, predicate, window }, tq) =>
      tq.select({ items: [tq.selectStar()], from: source, where: predicate, context: window }),
  );

  /**
   * The SQL of `node`, whether printing it read the invocation's bound tree,
   * and whether printing the bound tree as a plain node gives the same result.
   */
  function rendering(node: QueryNode, levels = false) {
    // A read of the bound tree builds it through `boundBody`.
    const builds = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const rendered = render(node, { levels });
    const readsBoundTree = builds.mock.calls.length > 0;
    builds.mockRestore();
    // The bound root without its template.
    const bound = render(invocationRoot(node), { levels });
    return {
      sql: rendered.sql,
      readsBoundTree,
      sameAsBoundTree: JSON.stringify(rendered) === JSON.stringify(bound),
    };
  }

  it('renders the text of the bound tree without reading it', () => {
    const substituted = q.template(
      { value: 'expression', bound: 'number' },
      ({ value, bound }, tq) => tq.call('least', [tq.call('abs', [value]), bound]),
    );
    const colliding = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, tq.param('n', 2, 'int64')]),
    );
    const twice = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, value]),
    );
    const anonymous = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, tq.param(undefined, 2, 'int64')]),
    );
    const conjunction = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.binary(value, { and: {} }, tq.ident('b')),
    );
    const exists = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('exists', [value]),
    );
    const ordered = q.template('statement', { order: 'expression' }, ({ order }, tq) =>
      tq.select({ items: [tq.selectStar()], from: tq.ident('t'), order_by: [tq.sort(order)] }),
    );
    const grouped = q.template('statement', { key: 'expression' }, ({ key }, tq) =>
      tq.select({ items: [tq.selectItem(key)], from: tq.ident('t'), group_by: [key] }),
    );
    const bucketed = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.timeBucket(tq.call('toDateTime', [value]), tq.interval(1, 'hour'), tq.string('UTC')),
    );
    const columns = q.template(
      'statement',
      { columns: { list: 'select_item' } },
      ({ columns }, tq) => tq.select({ items: columns, from: tq.ident('t') }),
    );
    const operand = q.template({ value: 'expression' }, ({ value }, tq) => tq.epochMillis(value));
    const outer = q.template(
      'statement',
      { inner: 'context', outer: 'context' },
      ({ inner, outer }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: level.compose({
            source: tq.ident('logs'),
            predicate: tq.bool(true),
            window: inner,
          }),
          context: outer,
        }),
    );
    const parameter = q.uncached.param('n', 1, 'int64');
    expect({
      substituted: rendering(substituted.bind({ value: parameter, bound: q.uncached.number(3) })),
      colliding: rendering(colliding.bind({ value: parameter })),
      twice: rendering(twice.bind({ value: parameter })),
      anonymous: rendering(anonymous.bind({ value: q.uncached.param(undefined, 1, 'int64') })),
      conjunction: rendering(
        conjunction.bind({
          value: q.uncached.binary(q.uncached.ident('x'), { and: {} }, q.uncached.ident('y')),
        }),
      ),
      exists: rendering(
        exists.bind({
          value: q.uncached.scalarSubquery(
            q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] }),
          ),
        }),
      ),
      orderByAll: rendering(ordered.bind({ order: q.uncached.syntax.expression('ALL') })),
      groupBy: rendering(grouped.bind({ key: q.uncached.ident('k') })),
      timeBucket: rendering(bucketed.bind({ value: q.uncached.ident('ts') })),
      level: rendering(
        level.bind({ source: q.uncached.ident('logs'), predicate: parameter, window }),
        true,
      ),
      nestedLevels: rendering(outer.bind({ inner: window, outer: undefined }), true),
      listSlot: rendering(
        columns.bind({ columns: [q.uncached.selectItem(q.uncached.ident('a'))] }),
      ),
      macroOperand: rendering(operand.bind({ value: q.uncached.ident('ts') })),
    }).toEqual({
      substituted: {
        sql: 'least(abs({qp0:Int64}), 3)',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      colliding: {
        sql: 'plus({qp0:Int64}, {qp1:Int64})',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      // The invocation composes over its body, at a root as below a parent, so a
      // value that the body reads twice takes one position. The bound tree
      // holds the value at two places and gives it two.
      twice: {
        sql: 'plus({qp0:Int64}, {qp0:Int64})',
        readsBoundTree: false,
        sameAsBoundTree: false,
      },
      anonymous: {
        sql: 'plus({qp0:Int64}, {qp1:Int64})',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      conjunction: { sql: 'x AND y AND b', readsBoundTree: false, sameAsBoundTree: true },
      exists: { sql: 'EXISTS (SELECT 1)', readsBoundTree: false, sameAsBoundTree: true },
      orderByAll: {
        sql: 'SELECT * FROM t ORDER BY ALL',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      groupBy: { sql: 'SELECT k FROM t GROUP BY k', readsBoundTree: false, sameAsBoundTree: true },
      timeBucket: {
        sql: "toDateTime64(toStartOfInterval(toDateTime(ts), INTERVAL 1 HOUR, 'UTC'), 3, 'UTC')",
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      level: {
        sql: 'SELECT * FROM logs WHERE {qp0:Int64}',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      nestedLevels: {
        sql: 'SELECT * FROM (SELECT * FROM logs WHERE true)',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      listSlot: { sql: 'SELECT a FROM t', readsBoundTree: false, sameAsBoundTree: true },
      macroOperand: {
        sql: "toUnixTimestamp64Milli(toDateTime64(ts, 3, 'UTC'))",
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
    });
  });

  it('renders a slot bound to an invocation as the bound tree renders', () => {
    const outer = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, tq.number(1)]),
    );
    const inner = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
    const selected = q.template('statement', { value: 'expression' }, ({ value }, tq) =>
      tq.select({ items: [tq.selectItem(value)], from: tq.ident('t') }),
    );
    const twice = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, value]),
    );
    const wrapped = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('negate', [outer.nest({ value })]),
    );
    const colliding = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [outer.nest({ value }), tq.param('n', 2, 'int64')]),
    );
    const cases = {
      expression: outer.bind({ value: inner.bind({ value: q.uncached.number(-2) }) }),
      // Both trees bind `n`.
      collidingNested: colliding.bind({
        value: inner.bind({ value: q.uncached.param('n', 1, 'int64') }),
      }),
      // The nested invocation's argument is a slot of the enclosing template bound to an invocation.
      nestedArgument: wrapped.bind({ value: inner.bind({ value: q.uncached.number(-3) }) }),
      // A value with a placeholder that the body reads twice takes one position
      // in the invocation and two in the bound tree.
      twice: twice.bind({ value: inner.bind({ value: q.uncached.param('n', 1, 'int64') }) }),
      nested: selected.bind({
        value: outer.bind({ value: inner.bind({ value: q.uncached.ident('x') }) }),
      }),
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([key, node]) => [
          key,
          {
            sql: render(node).sql,
            bound: render(invocationRoot(node)).sql,
          },
        ]),
      ),
    ).toMatchInlineSnapshot(`
      {
        "collidingNested": {
          "bound": "plus(plus(abs({qp0:Int64}), 1), {qp1:Int64})",
          "sql": "plus(plus(abs({qp0:Int64}), 1), {qp1:Int64})",
        },
        "expression": {
          "bound": "plus(abs(-2), 1)",
          "sql": "plus(abs(-2), 1)",
        },
        "nested": {
          "bound": "SELECT plus(abs(x), 1) FROM t",
          "sql": "SELECT plus(abs(x), 1) FROM t",
        },
        "nestedArgument": {
          "bound": "negate(plus(abs(-3), 1))",
          "sql": "negate(plus(abs(-3), 1))",
        },
        "twice": {
          "bound": "plus(abs({qp0:Int64}), abs({qp1:Int64}))",
          "sql": "plus(abs({qp0:Int64}), abs({qp0:Int64}))",
        },
      }
    `);
  });

  it('renders list, optional, and nested slots from the prepared body', () => {
    const grouped = q.template(
      'statement',
      {
        where: { optional: 'expression' },
        dimensions: { list: 'grouping_element' },
        sorts: { list: 'sort' },
        args: { list: 'expression' },
      },
      ({ where, dimensions, sorts, args }, tq) =>
        tq.select({
          items: [tq.selectItem(tq.call('concat', [tq.ident('a'), args]))],
          from: tq.ident('t'),
          where,
          group_by: [tq.ident('a'), dimensions],
          order_by: sorts,
        }),
    );
    const wholeGroupBy = q.template(
      'statement',
      { dimensions: { list: 'grouping_element' } },
      ({ dimensions }, tq) =>
        tq.select({ items: [tq.selectStar()], from: tq.ident('t'), group_by: dimensions }),
    );
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const nested = q.template(
      'statement',
      { value: 'expression', columns: { list: 'select_item' } },
      ({ value, columns }, tq) =>
        tq.select({
          items: [tq.selectItem(absolute.nest({ value })), columns],
          from: tq.ident('t'),
        }),
    );
    const ident = (name: string) => q.uncached.ident(name);
    expect({
      present: rendering(
        grouped.bind({
          where: q.uncached.binary(ident('b'), { greater_than: {} }, q.uncached.number(1)),
          dimensions: [ident('b'), ident('c')],
          sorts: [q.uncached.sort(ident('a'))],
          args: [ident('x'), ident('y')],
        }),
      ),
      absent: rendering(
        grouped.bind({
          where: undefined,
          dimensions: [],
          sorts: [q.uncached.sort(ident('a'))],
          args: [],
        }),
      ),
      wholeGroupBy: rendering(wholeGroupBy.bind({ dimensions: [ident('b')] })),
      nested: rendering(
        nested.bind({ value: ident('v'), columns: [q.uncached.selectItem(ident('w'))] }),
      ),
    }).toEqual({
      present: {
        sql: 'SELECT concat(a, x, y) FROM t WHERE b > 1 GROUP BY a, b, c ORDER BY a',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      absent: {
        sql: 'SELECT concat(a) FROM t GROUP BY a ORDER BY a',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      wholeGroupBy: {
        sql: 'SELECT * FROM t GROUP BY b',
        readsBoundTree: false,
        sameAsBoundTree: true,
      },
      nested: { sql: 'SELECT abs(v), w FROM t', readsBoundTree: false, sameAsBoundTree: true },
    });
  });

  it('renders a list node bound to a list slot as the array of its elements', () => {
    const grouped = q.template(
      'statement',
      {
        dimensions: { list: 'grouping_element' },
        sorts: { optional: { list: 'sort' } },
        args: { list: 'expression' },
        columns: { list: 'select_item' },
      },
      ({ dimensions, sorts, args, columns }, tq) =>
        tq.select({
          items: [tq.selectItem(tq.call('concat', [tq.ident('a'), args])), columns],
          from: tq.ident('t'),
          group_by: [tq.ident('a'), dimensions],
          order_by: sorts,
        }),
    );
    const nested = q.template(
      'statement',
      { columns: { list: 'select_item' } },
      ({ columns }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: grouped.nest({
            dimensions: [],
            sorts: undefined,
            args: [],
            columns,
          }),
        }),
    );
    const ident = (name: string) => q.uncached.ident(name);
    const arrays = {
      dimensions: [ident('b'), ident('c')],
      sorts: [q.uncached.sort(ident('a'))],
      args: [q.cached.syntax.expression('x + 1'), ident('y')],
      columns: [q.cached.syntax.selectItem('d AS e'), q.uncached.selectItem(ident('f'))],
    };
    const lists = {
      dimensions: q.uncached.nodeList([arrays.dimensions[0]!]).concat(arrays.dimensions[1]!),
      sorts: q.uncached.nodeList(arrays.sorts),
      args: q.uncached.nodeList(arrays.args),
      columns: q.uncached.nodeList(arrays.columns),
    };
    const listed = grouped.bind(lists);
    const parsed = listed.parseStatement(clickhouseDialect.context);
    expect({
      grouped: rendering(listed),
      nested: rendering(nested.bind({ columns: lists.columns })),
      parsed: QueryInvocationNode.is(parsed) && parsed.arguments[2] === lists.args,
      analysis: freeNames(levelReferences(parsed, clickhouseDialect.context)),
    }).toEqual({
      grouped: rendering(grouped.bind(arrays)),
      nested: rendering(nested.bind({ columns: arrays.columns })),
      parsed: true,
      analysis: freeNames(
        levelReferences(
          grouped.bind(arrays).parseStatement(clickhouseDialect.context),
          clickhouseDialect.context,
        ),
      ),
    });
    expect(rendering(listed).sql).toBe(
      'SELECT concat(a, x + 1, y), d AS e, f FROM t GROUP BY a, b, c ORDER BY a',
    );
  });

  it('renders a name slot from its value', () => {
    const projection = q.template(
      'statement',
      { value: 'expression', alias: 'unqualified_identifier', source: 'unqualified_identifier' },
      ({ value, alias, source }, tq) =>
        tq.select({
          items: [tq.aliasedSelectItem(tq.selectItem(tq.call('abs', [value])), alias)],
          from: tq.aliasedRelation(tq.ident('logs'), source),
        }),
    );
    const bindProjection = (alias: string) =>
      projection.bind({
        value: q.cached.ident('x'),
        alias: q.cached.unqualifiedIdentifier(alias),
        source: q.cached.unqualifiedIdentifier('l'),
      });
    const ranked = q.template({ name: 'unqualified_identifier' }, ({ name }, tq) =>
      tq.over(tq.call('row_number', []), tq.windowReference(name)),
    );
    expect({
      projections: [rendering(bindProjection('a')), rendering(bindProjection('b'))],
      window: rendering(ranked.bind({ name: q.uncached.unqualifiedIdentifier('w') })),
    }).toEqual({
      projections: [
        { sql: 'SELECT abs(x) AS a FROM logs AS l', readsBoundTree: false, sameAsBoundTree: true },
        { sql: 'SELECT abs(x) AS b FROM logs AS l', readsBoundTree: false, sameAsBoundTree: true },
      ],
      window: { sql: 'row_number() OVER w', readsBoundTree: false, sameAsBoundTree: true },
    });
  });

  it('rejects a slot node outside an invocation of its template', () => {
    let slot: QueryNode | undefined;
    q.template({ value: 'expression' }, ({ value }, tq) => {
      slot = value;
      return tq.call('abs', [value]);
    });
    expect(() =>
      render(q.uncached.select({ items: [q.uncached.selectItem(slot as never)] })),
    ).toThrow(QueryTemplateError);
  });
});
