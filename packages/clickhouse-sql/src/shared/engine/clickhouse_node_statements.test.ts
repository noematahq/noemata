import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { planStatementAST } from '@noemata/sql/engine/plan_statement.ts';
import type { InMemoryOp } from '@noemata/sql/plan/in_memory_type_rules.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { referencedTables } from '@noemata/sql/table_references.ts';
import { composeStatementAST } from '../compose_statement.ts';
import { ClickHouseDialect } from '../dialect.ts';
import {
  fragmentPlannerView,
  parsedStatementAST,
  statementFragment,
  viewSummary,
  type PlannerView,
} from '../testing/fragment_planner_views.ts';
import { CLICKHOUSE_OP } from './clickhouse_operations.ts';
import { ClickHouseStatementReader } from './clickhouse_statement_reader.ts';

const dialect = new ClickHouseDialect({
  join_default_strictness: 'ALL',
  count_distinct_implementation: 'uniqExact',
  enable_global_with_statement: 0,
});
const settings = dialect.engineSettings;
const u = q.uncached;
const c = q.cached;

/**
 * The statement AST that the dialect composes for `root` in `region` for an
 * execution: the values that the tree holds, by position, then a hole for
 * each free placeholder with the value of `outside` for its name.
 */
function composed(
  root: QueryNode,
  region: ASTRegion,
  outside: Readonly<Record<string, unknown>> | undefined,
): StatementAST {
  // The statement is read while its region lives, and no release of the process table runs in between.
  using composed = composeStatementAST(
    root,
    { region, levels: false, parameters: outside, interning: q.process },
    'executed',
  );
  return composed.statement;
}

/** The paths at which two planner views differ, each with the value of `first` and the value of `second`. */
function differences(first: unknown, second: unknown, path: string): string[] {
  if (isDeepStrictEqual(first, second)) {
    return [];
  }
  if (Array.isArray(first) && Array.isArray(second) && first.length === second.length) {
    return first.flatMap((value, index) => differences(value, second[index], `${path}[${index}]`));
  }
  if (isRecord(first) && isRecord(second)) {
    return [...new Set([...Object.keys(first), ...Object.keys(second)])]
      .sort()
      .flatMap((key) => differences(first[key], second[key], path === '' ? key : `${path}.${key}`));
  }
  return [`${path}: ${shown(first)} / ${shown(second)}`];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function shown(value: unknown): string {
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

/** The engine's view of the statement text `sql` with `parameters`, parsed and encoded into `region`. */
function textView(
  sql: string,
  parameters: Readonly<Record<string, unknown>>,
  region: ASTRegion,
): PlannerView {
  return fragmentPlannerView(
    parsedStatementAST(sql, statementFragment(sql, region), parameters),
    settings,
    new FragmentPrograms(),
  );
}

/**
 * What the engine returns for the statement AST that the dialect composes
 * for `root`, beside its result for the print of that statement AST:
 * `outcome` is `plan` or the keyword of a remote result, `text` tells
 * whether the two results are equal, and `differences` lists the paths at
 * which two plans differ, each with the value for the text and the value
 * for the composed statement.
 */
function composedResult(
  root: QueryNode,
  region: ASTRegion,
): { view: PlannerView; sql: string; outcome: string; text: boolean; differences: string[] } {
  const view = fragmentPlannerView(
    composed(root, region, undefined),
    settings,
    new FragmentPrograms(),
  );
  const { sql, parameters } = dialect.render(root);
  const text = textView(sql, parameters ?? {}, region);
  return {
    view,
    sql,
    outcome: viewSummary(view),
    text: isDeepStrictEqual(text, view),
    differences: viewSummary(text) === viewSummary(view) ? differences(text, view, '') : [],
  };
}

interface PlanView {
  plan: { query: { rows: { items: Record<string, unknown>[]; where: unknown } } };
}

/** A condition of two comparisons, as a planner view holds it. */
interface ComparisonPair {
  apply: { arguments: { apply: { arguments: unknown[] } }[] };
}

/** The expression of the first projection item of a planner view that holds a plan. */
function firstItemExpression(view: PlannerView): unknown {
  const { plan } = view as PlanView;
  return (plan.query.rows.items[0]!.computed as { expression: unknown }).expression;
}

const item = (expression: QueryExpressionNode, name: string) =>
  u.aliasedSelectItem(u.selectItem(expression), u.unqualifiedIdentifier(name));

/** `SELECT <expression> AS r FROM ext` */
const projecting = (expression: QueryExpressionNode): QueryNode =>
  u.select({ items: [item(expression, 'r')], from: u.ident('ext') });

/** `SELECT a FROM ext WHERE <condition>` */
const filtering = (condition: QueryExpressionNode): QueryNode =>
  u.select({ items: [u.selectItem(u.ident('a'))], from: u.ident('ext'), where: condition });

/** `SELECT a FROM ext WHERE a > 1`, a derived table without an alias where it is a relation. */
const derived = u.select({
  items: [u.selectItem(u.ident('a'))],
  from: u.ident('ext'),
  where: u.binary(u.ident('a'), { greater_than: {} }, u.number(1)),
});

/** `SELECT <items> FROM ext AS <alias> INNER JOIN <right> ON <alias>.a = <key>` */
const joining = (alias: string, right: typeof derived, key: string | string[]): typeof derived =>
  u.select({
    items: [u.selectItem(u.ident([alias, 'a']))],
    from: u.join({
      inner: {
        left: u.aliasedRelation(u.ident('ext'), u.unqualifiedIdentifier(alias)),
        right,
        condition: { on: u.binary(u.ident([alias, 'a']), { equal: {} }, u.ident(key)) },
      },
    }),
  });

const statementTemplate = q.template(
  'statement',
  { bound: 'number', name: 'string' },
  ({ bound, name }, tq) =>
    tq.select({
      items: [tq.selectItem(tq.ident('a'))],
      from: tq.ident('ext'),
      where: tq.binary(
        tq.binary(tq.ident('a'), { greater_than: {} }, bound),
        { and: {} },
        tq.binary(tq.ident('s'), { equal: {} }, name),
      ),
    }),
);

/** `<value> + <scale>`, whose literal slot a use in an expression position binds as a parameter record. */
const scaled = q.template({ value: 'expression', scale: 'number' }, ({ value, scale }, tq) =>
  tq.binary(value, { add: {} }, scale),
);

/** `s = <name> OR <flag>`, whose literal slots a use in an expression position binds as parameter records. */
const named = q.template({ name: 'string', flag: 'bool' }, ({ name, flag }, tq) =>
  tq.binary(tq.binary(tq.ident('s'), { equal: {} }, name), { or: {} }, flag),
);

/** `a + 1`, one interned node that a statement holds twice. */
const keptExpression = c.binary(c.ident('a'), { add: {} }, c.number(1));

/** `SELECT k FROM ext WHERE k > 1`, one interned select that a statement holds twice. */
const keptSelect = c.select({
  items: [c.selectItem(c.ident('k'))],
  from: c.ident('ext'),
  where: c.binary(c.ident('k'), { greater_than: {} }, c.number(1)),
});

/** The macros that the executor computes as one operation, each over the column `s`. */
const SINGLE_OPERATION_MACROS: readonly { name: string; root: QueryNode; op: InMemoryOp }[] = [
  { name: 'sha256_hex', root: projecting(u.sha256Hex(u.ident('s'))), op: CLICKHOUSE_OP.sha256_hex },
  {
    name: 'iso_timestamp',
    root: projecting(u.isoTimestamp(u.ident('s'))),
    op: CLICKHOUSE_OP.iso_timestamp,
  },
  {
    name: 'encode_route_segment',
    root: projecting(u.encodeRouteSegment(u.ident('s'))),
    op: CLICKHOUSE_OP.encode_route_segment,
  },
];

/** Why the engine's result for a composed statement differs from its result for the print of the statement. */
const TEXT_DIFFERENCE_REASONS = {
  join_operand_alias:
    'The printer names a derived table without an alias that is a join operand, so the text holds an alias that the fragment does not.',
} as const;

const JOIN_OPERAND = 'plan.query.rows.source.join.right.subquery';

/** Timestamp and timerange macro nodes, each with the print of the expansion that the composition writes. */
const TIME_MACROS: readonly { name: string; root: QueryNode; sql: string }[] = [
  {
    name: 'a timestamp macro',
    root: projecting(u.timestamp(u.ident('t'), u.string('UTC'))),
    sql: "SELECT toDateTime64(t, 3, 'UTC') AS r FROM ext",
  },
  {
    name: 'a timerange macro over literals',
    root: filtering(u.timerange(u.ident('t'), u.number(1), u.number(2))),
    sql: 'SELECT a FROM ext WHERE t >= fromUnixTimestamp64Milli(1) AND t < fromUnixTimestamp64Milli(2)',
  },
  {
    name: 'a timerange macro over parameters',
    root: filtering(
      u.timerange(u.ident('t'), u.param(undefined, 1, 'int64'), u.param(undefined, 2, 'int64')),
    ),
    sql: 'SELECT a FROM ext WHERE t >= fromUnixTimestamp64Milli({qp0:Int64}) AND t < fromUnixTimestamp64Milli({qp1:Int64})',
  },
];

/**
 * Statements built as query nodes. The engine plans the statement AST that
 * the dialect composes for the root. `sql` is the print of that statement
 * AST, and `outcome` is `plan` or the keyword of a remote result. `text`
 * tells whether the result equals the engine's result for `sql`, parsed and
 * encoded. Where it does not, `reason` tells why and `differences` lists
 * the paths at which the two plans differ.
 */
const STATEMENTS: readonly {
  name: string;
  root: QueryNode;
  sql: string;
  outcome: string;
  text: boolean;
  reason: keyof typeof TEXT_DIFFERENCE_REASONS | null;
  differences: readonly string[];
}[] = [
  {
    name: 'a sha256_hex macro',
    root: SINGLE_OPERATION_MACROS[0]!.root,
    sql: 'SELECT lower(hex(SHA256(s))) AS r FROM ext',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'an iso_timestamp macro',
    root: SINGLE_OPERATION_MACROS[1]!.root,
    sql: "SELECT concat(substring(formatDateTime(toDateTime64(s, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z') AS r FROM ext",
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'an encode_route_segment macro',
    root: SINGLE_OPERATION_MACROS[2]!.root,
    sql: "SELECT replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(encodeURLComponent(s), '%21', '!'), '%27', '\\''), '%28', '('), '%29', ')'), '%2A', '*'), '%40', '@') AS r FROM ext",
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  ...TIME_MACROS.map((macro) => ({
    ...macro,
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  })),
  {
    name: 'a derived table without an alias in FROM',
    root: u.select({ items: [u.selectStar()], from: derived }),
    sql: 'SELECT * FROM (SELECT a FROM ext WHERE a > 1)',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'a nested derived table without an alias in FROM',
    root: u.select({
      items: [u.selectStar()],
      from: u.select({ items: [u.selectStar()], from: derived }),
    }),
    sql: 'SELECT * FROM (SELECT * FROM (SELECT a FROM ext WHERE a > 1))',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'a derived table without an alias as a join operand',
    root: joining('l', derived, 'a'),
    sql: 'SELECT l.a FROM ext AS l INNER JOIN (SELECT a FROM ext WHERE a > 1) AS __subquery_1 ON l.a = a',
    outcome: 'plan',
    text: false,
    reason: 'join_operand_alias',
    differences: [`${JOIN_OPERAND}.alias: "__subquery_1" / null`],
  },
  {
    name: 'a column qualified with the name the composition gives a join operand',
    root: joining('l', derived, ['__subquery_1', 'a']),
    sql: 'SELECT l.a FROM ext AS l INNER JOIN (SELECT a FROM ext WHERE a > 1) AS __subquery_1 ON l.a = __subquery_1.a',
    outcome: 'plan',
    text: false,
    reason: 'join_operand_alias',
    differences: [`${JOIN_OPERAND}.alias: "__subquery_1" / null`],
  },
  {
    name: 'derived tables without an alias as join operands of two levels',
    root: joining('l', joining('m', derived, 'a'), 'a'),
    sql: 'SELECT l.a FROM ext AS l INNER JOIN (SELECT m.a FROM ext AS m INNER JOIN (SELECT a FROM ext WHERE a > 1) AS __subquery_1 ON m.a = a) AS __subquery_1 ON l.a = a',
    outcome: 'plan',
    text: false,
    reason: 'join_operand_alias',
    differences: [
      `${JOIN_OPERAND}.alias: "__subquery_1" / null`,
      `${JOIN_OPERAND}.query.rows.source.join.right.subquery.alias: "__subquery_1" / null`,
    ],
  },
  {
    name: 'a conjunction of three conditions, which the composition writes as nested calls',
    root: filtering(
      u.binary(
        u.binary(
          u.binary(u.ident('a'), { greater_than: {} }, u.number(1)),
          { and: {} },
          u.binary(u.ident('a'), { less_than: {} }, u.number(9)),
        ),
        { and: {} },
        u.binary(u.ident('s'), { equal: {} }, u.string('x')),
      ),
    ),
    sql: "SELECT a FROM ext WHERE a > 1 AND a < 9 AND s = 'x'",
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'a disjunction whose right operand is a conjunction',
    root: filtering(
      u.binary(
        u.binary(u.ident('a'), { greater_than: {} }, u.number(8)),
        { or: {} },
        u.binary(
          u.binary(u.ident('a'), { less_than: {} }, u.number(2)),
          { and: {} },
          u.binary(u.ident('s'), { equal: {} }, u.string('x')),
        ),
      ),
    ),
    sql: "SELECT a FROM ext WHERE a > 8 OR a < 2 AND s = 'x'",
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'a union of three selects, which the composition writes as a nested first set operation',
    root: u.setOperation({
      left: u.setOperation({
        left: derived,
        operator: { union: {} },
        quantifier: { all: {} },
        right: derived,
      }),
      operator: { union: {} },
      quantifier: { all: {} },
      right: derived,
    }),
    sql: 'SELECT a FROM ext WHERE a > 1 UNION ALL SELECT a FROM ext WHERE a > 1 UNION ALL SELECT a FROM ext WHERE a > 1',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'an interned statement that holds one expression twice',
    root: c.select({
      items: [c.aliasedSelectItem(c.selectItem(keptExpression), c.unqualifiedIdentifier('r'))],
      from: c.ident('ext'),
      where: c.binary(keptExpression, { greater_than: {} }, c.number(2)),
    }),
    sql: 'SELECT a + 1 AS r FROM ext WHERE a + 1 > 2',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'an interned statement that joins one select with itself',
    root: c.select({
      items: [c.selectItem(c.ident(['l', 'k']))],
      from: c.join({
        inner: {
          left: c.aliasedRelation(keptSelect, c.unqualifiedIdentifier('l')),
          right: c.aliasedRelation(keptSelect, c.unqualifiedIdentifier('r')),
          condition: { on: c.binary(c.ident(['l', 'k']), { equal: {} }, c.ident(['r', 'k'])) },
        },
      }),
    }),
    sql: 'SELECT l.k FROM (SELECT k FROM ext WHERE k > 1) AS l INNER JOIN (SELECT k FROM ext WHERE k > 1) AS r ON l.k = r.k',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
  {
    name: 'text leaves of two levels that bind one parameter name',
    root: u.select({
      items: [u.selectStar()],
      from: u.select({
        items: [u.selectStar()],
        from: u.ident('ext'),
        where: u.syntax.expression({ sql: 's = {p:String}', parameters: { p: 'a' } }),
      }),
      where: u.syntax.expression({ sql: 's != {p:String}', parameters: { p: 'b' } }),
    }),
    sql: 'SELECT * FROM (SELECT * FROM ext WHERE s = {qp0:String}) WHERE s != {qp1:String}',
    outcome: 'plan',
    text: true,
    reason: null,
    differences: [],
  },
];

describe('the fragment planner over the statement AST of a query node', () => {
  it('returns the listed outcome for each root, and the result for its print outside the listed differences', () => {
    using region = createRegionOf(false, false);
    expect(
      STATEMENTS.map(({ name, root, reason }) => {
        const { sql, outcome, text, differences: found } = composedResult(root, region);
        return { name, sql, outcome, text, reason: text ? null : reason, differences: found };
      }),
    ).toEqual(
      STATEMENTS.map(({ name, sql, outcome, text, reason, differences: listed }) => ({
        name,
        sql,
        outcome,
        text,
        reason,
        differences: listed,
      })),
    );
  });

  it('records the tables of each statement at its composition as the walk of its node finds them', () => {
    using region = createRegionOf(false, false);
    const tables = (root: QueryNode) => {
      using statement = composeStatementAST(
        root,
        { region, levels: false, parameters: undefined, interning: q.process },
        'executed',
      );
      return [...statement.tables].sort();
    };
    // The second composition references the fragments that the first kept.
    expect(
      STATEMENTS.map(({ name, root }) => ({ name, first: tables(root), second: tables(root) })),
    ).toEqual(
      STATEMENTS.map(({ name, root }) => {
        const walked = [...referencedTables(root, dialect.context)].sort();
        return { name, first: walked, second: walked };
      }),
    );
  });

  it('lists a statement for every reason of a difference from the print', () => {
    expect(
      [...new Set(STATEMENTS.map(({ reason }) => reason))]
        .filter((reason) => reason !== null)
        .sort(),
    ).toEqual(Object.keys(TEXT_DIFFERENCE_REASONS).sort());
  });

  // A macro node composes as its expansion, and the engine plans the expansion of each listed macro as one operation of the executor.
  it('plans a macro that the executor computes as one operation as that operation', () => {
    using region = createRegionOf(false, false);
    const source = { name: { identifier: 's', reads: { column: null } } };
    expect(
      SINGLE_OPERATION_MACROS.map(({ name, root }) => ({
        name,
        expression: firstItemExpression(composedResult(root, region).view),
      })),
    ).toEqual(
      SINGLE_OPERATION_MACROS.map(({ name, op }) => ({
        name,
        expression: { apply: { op, arguments: [source] } },
      })),
    );
  });

  // A timestamp and a timerange macro node compose as their expansions, which the engine plans in memory.
  it('plans a timestamp and a timerange macro node in memory', () => {
    using region = createRegionOf(false, false);
    expect(
      TIME_MACROS.map(({ name, root }) => {
        const { sql, outcome } = composedResult(root, region);
        return { name, sql, outcome };
      }),
    ).toEqual(TIME_MACROS.map(({ name, sql }) => ({ name, sql, outcome: 'plan' })));
  });

  // A use of a template in a statement position composes inline, and a literal bound to a slot of a literal kind in an expression position is a parameter record, as it is among the arguments of a composition.
  it('reads a literal bound to a slot of a statement template as a parameter with the type of the literal', () => {
    using region = createRegionOf(false, false);
    const root = statementTemplate.bind({ bound: u.number(3), name: u.string('x') });
    const statement = composed(root, region, undefined);
    const { view, sql, outcome, text } = composedResult(root, region);
    const { where } = (view as PlanView).plan.query.rows;
    expect({
      sql,
      outcome,
      text,
      parameters: statement.parameters,
      operands: (where as ComparisonPair).apply.arguments.map(
        (comparison) => comparison.apply.arguments[1],
      ),
    }).toEqual({
      sql: "SELECT a FROM ext WHERE a > 3 AND s = 'x'",
      outcome: 'plan',
      // The print writes each value as a literal, which the plan of the text reads as a constant.
      text: false,
      parameters: ['3', 'x'],
      operands: [
        { parameter: { value: 3, type: null } },
        { parameter: { value: 'x', type: null } },
      ],
    });
  });

  // A use of a template in an expression position composes over the body of the template, and a literal bound to a slot of kind number, string or bool is a parameter record among the arguments.
  // The executed statement holds the text of the number, so the value has the type of the literal of that text.
  it('reads a literal bound to a slot of an expression template as a parameter with the type of the literal', () => {
    using region = createRegionOf(false, false);
    const root = u.select({
      items: [
        item(scaled.bind({ value: u.ident('a'), scale: u.number(3) }), 'r'),
        item(scaled.bind({ value: u.ident('a'), scale: u.number('1.5') }), 'f'),
        item(scaled.bind({ value: u.ident('a'), scale: u.number('2.0') }), 'g'),
      ],
      from: u.ident('ext'),
      where: named.bind({ name: u.string('x'), flag: u.bool(false) }),
    });
    const statement = composed(root, region, undefined);
    const { view, sql, outcome, text } = composedResult(root, region);
    const { items, where } = (view as PlanView).plan.query.rows;
    const [comparison, flag] = (where as ComparisonPair).apply.arguments;
    expect({
      sql,
      outcome,
      text,
      parameters: statement.parameters,
      scales: items.map(
        ({ computed }) =>
          (computed as { expression: { apply: { arguments: unknown[] } } }).expression.apply
            .arguments[1],
      ),
      name: comparison!.apply.arguments[1],
      flag,
    }).toEqual({
      sql: "SELECT a + 3 AS r, a + 1.5 AS f, a + 2.0 AS g FROM ext WHERE s = 'x' OR false",
      outcome: 'plan',
      // The print writes each value as a literal, which the plan of the text reads as a constant.
      text: false,
      parameters: ['3', '1.5', '2.0', 'x', false],
      scales: [
        // Integer text takes its type from the value of the execution.
        { parameter: { value: 3, type: null } },
        // Text with a fraction is `Float64` whatever its value is.
        { parameter: { value: 1.5, type: { value: { float: { bits: 64 } }, nullable: false } } },
        { parameter: { value: 2, type: { value: { float: { bits: 64 } }, nullable: false } } },
      ],
      // A string and a boolean take their type from the value of the execution.
      name: { parameter: { value: 'x', type: null } },
      flag: { parameter: { value: false, type: null } },
    });
  });

  it('plans a Float64 parameter that holds text only for the number text that a literal slot binds', () => {
    using region = createRegionOf(false, false);
    const sql = 'SELECT a + {p:Float64} AS r FROM ext';
    expect(
      Object.fromEntries(
        ['3', '1e3', '-3', '0x10', 'abc', '', '18446744073709551616'].map((value) => [
          value,
          viewSummary(textView(sql, { p: value }, region)),
        ]),
      ),
    ).toEqual({
      '3': 'plan',
      '1e3': 'plan',
      // The executed statement holds only decimal text as a number literal; other text stays a `Float64` value for the database.
      '-3': 'plan',
      '0x10': 'projection_item',
      abc: 'projection_item',
      '': 'projection_item',
      // An integer literal outside the 64-bit range does not plan.
      '18446744073709551616': 'projection_item',
    });
  });

  it('reads the value of a placeholder that a level renames from the hole that the root gives the new name', () => {
    using region = createRegionOf(false, false);
    const sql = 'SELECT * FROM (SELECT * FROM ext WHERE s = {p_1:String}) WHERE s != {p:String}';
    const root = u.select({
      items: [u.selectStar()],
      from: u.select({
        items: [u.selectStar()],
        from: u.ident('ext'),
        where: u.syntax.expression('s = {p:String}'),
        context: { parameters: { suffix: '_1', names: ['p'] } },
      }),
      where: u.syntax.expression('s != {p:String}'),
    });
    const outside = { p: 'b', p_1: 'a' };
    const statement = composed(root, region, outside);
    const planned = planStatementAST(
      new ClickHouseStatementReader(statement, settings),
      statement.parameters,
      new FragmentPrograms(),
    );
    expect({
      parameters: statement.parameters,
      values: planned.parameters,
      text: isDeepStrictEqual(
        fragmentPlannerView(statement, settings, new FragmentPrograms()),
        textView(sql, outside, region),
      ),
    }).toEqual({
      // The holes follow the first occurrence of each name: the inner level first.
      parameters: ['a', 'b'],
      values: ['a', 'b'],
      text: true,
    });
    // Without values the holes stay empty, and the planner refuses the filter that reads them.
    using composedUnnamed = composeStatementAST(
      root,
      { region, levels: false, parameters: undefined, interning: q.process },
      'executed',
    );
    const unnamed = composedUnnamed.statement;
    expect({
      parameters: unnamed.parameters,
      result: viewSummary(fragmentPlannerView(unnamed, settings, new FragmentPrograms())),
    }).toEqual({
      parameters: [undefined, undefined],
      result: 'where_expression',
    });
  });
});
