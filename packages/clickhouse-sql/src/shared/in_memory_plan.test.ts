import { describe, expect, it } from 'vitest';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { q, type QueryExpressionNode, type QueryRelationNode } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['a']),
  unorderable: new Set(),
  scalar_types: new Map([['a', scalarValueType('number')]]),
};
const schemas = new Map([['ext', schema]]);
const query = (expression: QueryExpressionNode) =>
  q.uncached.select({
    items: [q.uncached.selectStar()],
    from: q.uncached.ident('ext'),
    where: expression,
  });

describe('in-memory plans under the settings of a dialect', () => {
  it('requires explicit empty-input semantics for a non-nullable grouped sum', () => {
    const sum = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(
            q.uncached.aggregate('sum', { expressions: [q.uncached.ident('a')] }),
          ),
          q.uncached.unqualifiedIdentifier('total'),
        ),
      ],
      from: q.uncached.ident('ext'),
    });
    expect(planInMemoryQuery(sum, schemas, {}, new ClickHouseDialect()).plan).toHaveProperty(
      'remote',
    );
    for (const value of [0, 1] as const) {
      const { plan: result } = planInMemoryQuery(
        sum,
        schemas,
        {},
        new ClickHouseDialect({ aggregate_functions_null_for_empty: value }),
      );
      expect(result).toHaveProperty('in_memory');
      if (isInMemoryPlan(result)) {
        const aggregate = result.in_memory.operations.find((operation) => 'aggregate' in operation);
        expect(aggregate).toMatchObject({
          aggregate: {
            aggregates: [
              {
                sum: { empty: value === 1 ? null : 0 },
                type: { nullable: value === 1 },
              },
            ],
          },
        });
      }
    }
  });

  it('plans count(DISTINCT x) only when count_distinct_implementation is uniqExact', () => {
    const distinct = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(
            q.uncached.aggregate('count', {
              expressions: [q.uncached.ident('a')],
              quantifier: { distinct: {} },
            }),
          ),
          q.uncached.unqualifiedIdentifier('n'),
        ),
      ],
      from: q.uncached.ident('ext'),
    });
    const plans = Object.fromEntries(
      [undefined, 'uniqExact', 'uniq', 'uniqCombined'].map((implementation) => [
        String(implementation),
        'in_memory' in
          planInMemoryQuery(
            distinct,
            schemas,
            {},
            new ClickHouseDialect({ count_distinct_implementation: implementation }),
          ).plan,
      ]),
    );
    expect(plans).toEqual({ undefined: false, uniqExact: true, uniq: false, uniqCombined: false });
  });

  it('plans a join only under the ALL strictness, spelled or configured', () => {
    const table: InMemorySchema = {
      columns: new Set(['k']),
      unorderable: new Set(),
      scalar_types: new Map([['k', scalarValueType('string')]]),
    };
    const tables = new Map([
      ['l', table],
      ['r', table],
    ]);
    const planned = (join: string, settings: Record<string, string> = {}) => {
      const dialect = new ClickHouseDialect(settings);
      const node = dialect.parseOrThrow(
        q.uncached,
        `SELECT l.k AS k FROM l ${join} r ON l.k = r.k`,
      );
      return 'in_memory' in planInMemoryQuery(node, tables, {}, dialect).plan;
    };
    expect({
      unset: planned('INNER JOIN'),
      configured: planned('INNER JOIN', { join_default_strictness: 'ALL' }),
      spelled: planned('ALL INNER JOIN', { join_default_strictness: 'ANY' }),
      any: planned('ANY INNER JOIN', { join_default_strictness: 'ALL' }),
      global: planned('GLOBAL ALL INNER JOIN'),
    }).toEqual({ unset: false, configured: true, spelled: true, any: false, global: false });
  });
});

describe('plans of SQL text with placeholders', () => {
  const dialect = new ClickHouseDialect();
  const predicate = (plan: ReturnType<typeof planInMemoryQuery>['plan']) =>
    isInMemoryPlan(plan)
      ? inlinedInMemoryFragments(
          plan.in_memory.operations.find((operation) => 'filter' in operation),
        )
      : plan.remote.keyword;

  it('plans a placeholder as a value hole that reads the value as an execution parameter', () => {
    const node = query(q.uncached.syntax.expression('a > {minimum:Float64}'));
    const planned = (parameters: Record<string, unknown>) =>
      planInMemoryQuery(node, schemas, parameters, dialect);
    const one = planned({ minimum: 1, other: 1 });
    const five = planned({ minimum: 5 });
    expect({
      one: { predicate: predicate(one.plan), parameters: one.parameters },
      five: { predicate: predicate(five.plan), parameters: five.parameters },
      unbound: predicate(planned({}).plan),
    }).toEqual({
      one: {
        predicate: {
          filter: {
            predicate: {
              compare: {
                operator: 'greater_than',
                left: { column: { ref: 0 } },
                right: { parameter: { index: 0 } },
                strings: 'utf8',
              },
            },
          },
        },
        parameters: [1],
      },
      five: { predicate: predicate(one.plan), parameters: [5] },
      unbound: 'where_expression',
    });
  });
});

describe('refusal reasons', () => {
  const columns: InMemorySchema = {
    columns: new Set(['i', 'n', 'f', 't']),
    unorderable: new Set(),
    scalar_types: new Map([
      ['i', { value: { integer: { bits: 64, signed: true } }, nullable: false }],
      ['n', { value: { integer: { bits: 64, signed: true } }, nullable: true }],
      ['f', { value: { float: { bits: 64 } }, nullable: false }],
      ['t', { value: { temporal: { unit: 'millisecond' } }, nullable: false }],
    ]),
  };
  const reason = (sql: string, settings: Record<string, string | number> = {}) => {
    const dialect = new ClickHouseDialect(settings);
    const { plan: result } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, sql),
      new Map([['ext', columns]]),
      {},
      dialect,
    );
    return 'remote' in result
      ? { keyword: result.remote.keyword, refusals: result.remote.refusals }
      : 'in memory';
  };

  it.each([
    [
      'SELECT i IN (1, 2) AS r FROM ext',
      { transform_null_in: 2 },
      'select_expression',
      'transform_null_in',
    ],
    ['SELECT CAST(n AS Float64) AS r FROM ext', {}, 'select_expression', 'cast_keep_nullable'],
    ['SELECT CAST(n AS Int64) AS r FROM ext', {}, 'select_expression', 'nullable_int64_cast'],
    ['SELECT CAST(n AS String) AS r FROM ext', {}, 'select_expression', 'nullable_string_cast'],
    ['SELECT f IS DISTINCT FROM i AS r FROM ext', {}, 'select_expression', 'float_distinct_from'],
    ['SELECT toDateTime64(t, 6) AS r FROM ext', {}, 'select_expression', 'datetime64_precision'],
    [
      "SELECT toDateTime64(t, 3, 'Mars/Olympus') AS r FROM ext",
      {},
      'select_expression',
      'unknown_timezone',
    ],
    [
      'SELECT fromUnixTimestamp64Milli(i) AS r FROM ext',
      {},
      'select_expression',
      'session_timezone',
    ],
    [
      'SELECT count(DISTINCT i) AS r FROM ext',
      { count_distinct_implementation: 'uniq' },
      'select_aggregate',
      'count_distinct_implementation',
    ],
    ['SELECT i FROM ext WHERE CAST(n AS Int64) > 0', {}, 'where_expression', 'nullable_int64_cast'],
  ] as const)('%s reports the dialect refusal keyword', (sql, settings, keyword, refusal) => {
    expect(reason(sql, settings)).toEqual({ keyword, refusals: [refusal] });
  });

  it('reports no refusal keyword when an operand type prevents in-memory execution', () => {
    expect(reason("SELECT CAST('x' AS Float64) AS r FROM ext")).toEqual({
      keyword: 'projection_item',
      refusals: [],
    });
  });
});

describe('placeholders in SQL text under a level parameter scope', () => {
  it('read the statement parameter under the name the level gives it', () => {
    const dialect = new ClickHouseDialect({});
    const u = q.uncached;
    const scope = { parameters: { suffix: '_1', names: ['n'] } };
    const schemas = new Map([
      [
        'ext',
        {
          columns: new Set(['i']),
          unorderable: new Set<string>(),
          scalar_types: new Map([['i', scalarValueType('number')]]),
        },
      ],
    ]);
    const nested = (rest: Parameters<typeof u.select>[0]) =>
      u.select({ items: [u.selectStar()], from: u.select({ ...rest, context: scope }) });
    const values = (
      node: QueryExpressionNode | ReturnType<typeof u.select>,
      parameters: Record<string, unknown>,
    ) => planInMemoryQuery(node, schemas, parameters, dialect).parameters;
    expect({
      limit: values(
        nested({
          items: [u.selectStar()],
          from: u.ident('ext'),
          fetch: { count: u.syntax.expression('{n:UInt32}') },
        }),
        { n: 1, n_1: 2 },
      ),
      projected: values(
        nested({
          items: [
            u.aliasedSelectItem(
              u.selectItem(u.syntax.expression('{n:String}')),
              u.unqualifiedIdentifier('v'),
            ),
          ],
          from: u.ident('ext'),
        }),
        { n: 'outer', n_1: 'inner' },
      ),
    }).toEqual({ limit: [2], projected: ['inner'] });
    const unscoped = planInMemoryQuery(
      nested({
        items: [u.selectStar()],
        from: u.ident('ext'),
        fetch: { count: u.syntax.expression('{n:UInt32}') },
      }),
      schemas,
      { n: 1 },
      dialect,
    ).plan;
    // The nested level reads `n_1`, which has no statement value.
    expect('remote' in unscoped).toBe(true);
  });

  it("read a value the text binds itself instead of the level's", () => {
    const dialect = new ClickHouseDialect({});
    const u = q.uncached;
    const schemas = new Map([
      [
        'ext',
        {
          columns: new Set(['s']),
          unorderable: new Set<string>(),
          scalar_types: new Map([['s', scalarValueType('string')]]),
        },
      ],
    ]);
    const node = u.select({
      items: [u.selectStar()],
      from: u.select({
        items: [u.selectStar()],
        from: u.ident('ext'),
        where: u.syntax.expression({ sql: 's = {p:String}', parameters: { p: 'a' } }),
        context: { parameters: { suffix: '_1', names: ['p'] } },
      }),
    });
    expect(planInMemoryQuery(node, schemas, { p: 'b', p_1: 'c' }, dialect).parameters).toEqual([
      'a',
    ]);
  });

  it("reads JOIN text placeholders in the current level, with the text's bindings taking precedence", () => {
    const u = q.uncached;
    const table = {
      columns: new Set(['k', 's']),
      unorderable: new Set<string>(),
      scalar_types: new Map([
        ['k', scalarValueType('number')],
        ['s', scalarValueType('string')],
      ]),
    };
    const schemas = new Map([
      ['l', table],
      ['r', table],
    ]);
    const nested = (from: QueryRelationNode) =>
      u.select({
        items: [u.selectStar()],
        from: u.select({
          items: [u.selectItem(u.ident(['l', 'k']))],
          from,
          context: { parameters: { suffix: '_1', names: ['p'] } },
        }),
      });
    const joined = (parameters?: Record<string, unknown>) =>
      nested(
        q.uncached.syntax.fromClause({
          sql: 'l ALL INNER JOIN r ON l.k = r.k AND r.s = {p:String}',
          ...(parameters !== undefined && { parameters }),
        }),
      );
    const structured = nested(
      u.join({
        inner: {
          left: u.ident('l'),
          right: u.ident('r'),
          condition: {
            on: u.binary(u.ident(['r', 's']), { equal: {} }, u.placeholder('p', 'string')),
          },
        },
      }),
    );
    const values = (node: ReturnType<typeof joined>, settings = {}) =>
      planInMemoryQuery(node, schemas, { p: 'a', p_1: 'c' }, new ClickHouseDialect(settings))
        .parameters;
    expect({
      scoped: values(joined()),
      bound: values(joined({ p: 'b' })),
      structured: values(structured, { join_default_strictness: 'ALL' }),
    }).toEqual({ scoped: ['c'], bound: ['b'], structured: ['c'] });
  });
});
