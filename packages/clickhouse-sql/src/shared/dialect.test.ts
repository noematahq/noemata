import { describe, expect, it, vi } from 'vitest';
import * as telemetry from '@noemata/telemetry';
import { queryInterval } from '@noemata/sql/query_interval.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { ClickHouseDialect, clickhouseDialect } from './dialect.ts';
import { FormatClauseError } from './format_clause_error.ts';
import { MaterializedRecursiveCTEError } from './materialized_recursive_cte_error.ts';
import { SQLParseError } from './parse_error.ts';

describe('clickhouseDialect', () => {
  it('names types and placeholders the way ClickHouse spells them', () => {
    expect(clickhouseDialect.typeName('datetime64')).toBe('DateTime64(3)');
    expect(clickhouseDialect.formatPlaceholder('from', 'DateTime')).toBe('{from:DateTime}');
  });

  it('classifies aggregates through their combinators', () => {
    expect(clickhouseDialect.isAggregateFunction('countIf')).toBe(true);
    expect(clickhouseDialect.isAggregateFunction('quantilesState')).toBe(true);
    expect(clickhouseDialect.isAggregateFunction('toString')).toBe(false);
    expect(clickhouseDialect.isColumnMatcher('COLUMNS')).toBe(true);
    expect(clickhouseDialect.isColumnMatcher('untuple')).toBe(false);
  });

  it('formats SQL for a reader and returns unparseable text unchanged', () => {
    expect(clickhouseDialect.format('SELECT a FROM t WHERE x = 1')).toBe(
      'SELECT a\nFROM t\nWHERE x = 1',
    );
    expect(clickhouseDialect.format('SELECT ((((')).toBe('SELECT ((((');
  });

  it('keeps the supplied value of an interval count placeholder', () => {
    const sql = 'SELECT toStartOfInterval(ts, INTERVAL {n:UInt32} MINUTE) FROM t';
    const supplied = clickhouseDialect.render(
      clickhouseDialect.parseOrThrow(q.uncached, sql, { n: 3 }),
    );
    const unbound = clickhouseDialect.render(clickhouseDialect.parseOrThrow(q.uncached, sql));
    expect({ supplied: supplied.parameters, unbound: unbound.parameters }).toEqual({
      supplied: { qp0: 3 },
      unbound: undefined,
    });
    expect(supplied.sql).toContain('{qp0:UInt32}');
  });

  it('parses authored SQL into the IR, reading ClickHouse spellings as IR shapes', () => {
    const node = clickhouseDialect.parseOrThrow(
      q.uncached,
      "SELECT countIf(StatusCode = 'Error') AS Errors, count() AS Total FROM {t:Identifier} WHERE x = {x:Int64} LIMIT {n:UInt64}",
      { t: 'spans', x: 1, n: 10 },
    );
    expect(node).toEqual(
      q.uncached.select({
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(
              q.uncached.aggregate(
                'count',
                { star: {} },
                {
                  filter: q.uncached.binary(
                    q.uncached.ident('StatusCode'),
                    { equal: {} },
                    q.uncached.string('Error'),
                  ),
                },
              ),
            ),
            q.uncached.unqualifiedIdentifier('Errors'),
          ),
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(q.uncached.aggregate('count', { star: {} })),
            q.uncached.unqualifiedIdentifier('Total'),
          ),
        ],
        from: q.uncached.ident('spans'),
        where: q.uncached.binary(
          q.uncached.ident('x'),
          { equal: {} },
          q.uncached.param('x', 1, 'int64'),
        ),
        fetch: { count: q.uncached.param('n', 10, 'uint64') },
      }),
    );
    expect(clickhouseDialect.render(node)).toEqual({
      sql: "SELECT countIf(StatusCode = 'Error') AS Errors, count() AS Total FROM spans WHERE x = {qp0:Int64} LIMIT {qp1:UInt64}",
      parameters: { qp0: 1, qp1: 10 },
      placeholders: [
        { name: 'qp0', type: 'Int64', start: 86, end: 97 },
        { name: 'qp1', type: 'UInt64', start: 104, end: 116 },
      ],
    });
  });

  it('inlines a bound identifier placeholder, quoting a name that is not identifier-shaped', () => {
    expect(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT * FROM {t:Identifier}', { t: 'db.tbl' }),
    ).toEqual(
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.ident(['db', 'tbl']),
      }),
    );
    expect(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT * FROM {t:Identifier}', {
        t: 'other-table',
      }),
    ).toEqual(
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.ident('other-table'),
      }),
    );
  });

  it('refuses a statement ending in FORMAT, in a select and in a set operation', () => {
    expect(() => clickhouseDialect.parseOrThrow(q.uncached, 'SELECT 1 FORMAT JSON')).toThrow(
      FormatClauseError,
    );
    expect(() =>
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT 1 UNION ALL SELECT 2 FORMAT TSV'),
    ).toThrow(/cannot end in `FORMAT TSV`/);
  });

  it('refuses a MATERIALIZED CTE inside WITH RECURSIVE, also in a subquery and with parseOrRaw', () => {
    const recursive =
      'WITH RECURSIVE ids AS MATERIALIZED (SELECT 1 AS n), t AS (SELECT n FROM ids UNION ALL SELECT n + 1 FROM t WHERE n < 3) SELECT n FROM t';
    expect(() => clickhouseDialect.parseOrThrow(q.uncached, recursive)).toThrow(
      new MaterializedRecursiveCTEError('ids'),
    );
    expect(() => clickhouseDialect.parseOrRaw(q.uncached, `SELECT * FROM (${recursive})`)).toThrow(
      MaterializedRecursiveCTEError,
    );
    // A materialized CTE in an outer WITH can feed a recursive subquery.
    expect(() =>
      clickhouseDialect.parseOrThrow(
        q.uncached,
        'WITH ids AS MATERIALIZED (SELECT 1 AS n) SELECT n FROM (WITH RECURSIVE t AS (SELECT n FROM ids UNION ALL SELECT n + 1 FROM t WHERE n < 3) SELECT n FROM t)',
      ),
    ).not.toThrow();
  });

  it('keeps an unbound identifier placeholder, and text it cannot read, for a later pass', () => {
    const unbound = clickhouseDialect.parseOrThrow(q.uncached, 'SELECT * FROM {t:Identifier}');
    expect(unbound.kind === 'select' && unbound.body.from).toEqual(
      q.cached.syntax.relation('{t:Identifier}'),
    );
    expect(clickhouseDialect.parseOrRaw(q.uncached, 'SELECT ((((', { a: 1 })).toEqual(
      q.uncached.syntax.statement({ sql: 'SELECT ((((', parameters: { a: 1 } }),
    );
    expect(() => clickhouseDialect.parseOrThrow(q.uncached, 'SELECT ((((', { a: 1 })).toThrow(
      QueryParseError,
    );
    expect(() => clickhouseDialect.parseOrRaw(q.uncached, 'SELECT 1 FORMAT JSON')).toThrow(
      FormatClauseError,
    );
  });

  it('renders a statement through the printer, binding parameters once', () => {
    expect(
      clickhouseDialect.render(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('a'))],
          from: q.uncached.ident('t'),
          where: q.uncached.binary(
            q.uncached.ident('x'),
            { equal: {} },
            q.uncached.param('x', 1, 'int64'),
          ),
        }),
      ),
    ).toEqual({
      sql: 'SELECT a FROM t WHERE x = {qp0:Int64}',
      parameters: { qp0: 1 },
      placeholders: [{ name: 'qp0', type: 'Int64', start: 26, end: 37 }],
    });
  });

  it('expands the time macros from their operands', () => {
    const render = (node: QueryNode) => clickhouseDialect.render(node);
    expect({
      time_bucket: render(
        q.uncached.timeBucket(
          q.uncached.ident('ts'),
          queryInterval({ value: 1, unit: 'minutes' }),
          q.uncached.string('UTC'),
        ),
      ),
      timerange: render(
        q.uncached.timerange(
          q.uncached.ident('ts'),
          q.uncached.param('start', 0, 'int64'),
          q.uncached.param('end', 3_600_000, 'int64'),
        ),
      ),
      timestamp: render(q.uncached.timestamp(q.uncached.ident('ts'), q.uncached.string('UTC'))),
      time_interval: render(q.uncached.timeInterval(q.uncached.number(60_000))),
    }).toEqual({
      time_bucket: {
        sql: "toDateTime64(toStartOfInterval(ts, INTERVAL 1 MINUTE, 'UTC'), 3, 'UTC')",
      },
      timerange: {
        sql: 'ts >= fromUnixTimestamp64Milli({qp0:Int64}) AND ts < fromUnixTimestamp64Milli({qp1:Int64})',
        parameters: { qp0: 0, qp1: 3_600_000 },
      },
      timestamp: { sql: "toDateTime64(ts, 3, 'UTC')" },
      time_interval: { sql: '60000' },
    });
  });

  it('parses an expression into the IR, inlining a bound identifier', () => {
    expect(clickhouseDialect.parseExpressionOrThrow(q.uncached, 'a + 1')).toEqual(
      q.uncached.binary(q.uncached.ident('a'), { add: {} }, q.uncached.number('1')),
    );
    expect(
      clickhouseDialect.parseExpressionOrThrow(q.uncached, '{col:Identifier} > 0', { col: 'x' }),
    ).toEqual(
      q.uncached.binary(q.uncached.ident('x'), { greater_than: {} }, q.uncached.number('0')),
    );
    const { cached } = q.table();
    expect(clickhouseDialect.parseExpressionOrRaw(cached, 'a + 1')).toBe(
      clickhouseDialect.parseExpressionOrThrow(cached, 'a + 1'),
    );
    // Uncached builders return a node that the process table holds for the same
    // body, so the text names a column that no other test file interns.
    expect(clickhouseDialect.parseExpressionOrRaw(q.uncached, 'dialect_uncached + 1')).not.toBe(
      clickhouseDialect.parseExpressionOrRaw(q.uncached, 'dialect_uncached + 1'),
    );
  });

  it('throws on an expression it cannot read, or returns the text as a raw node', () => {
    const thrown = (sql: string, parameters?: Record<string, unknown>) => {
      try {
        clickhouseDialect.parseExpressionOrThrow(q.uncached, sql, parameters);
      } catch (error) {
        return QueryParseError.is(error)
          ? { message: error.message, sql: error.sql, cause: SQLParseError.is(error.cause) }
          : error;
      }
      return undefined;
    };
    expect(thrown('a +')).toEqual({
      message: expect.stringMatching(/ at offset 3$/),
      sql: 'a +',
      cause: true,
    });
    expect(thrown('{col:Identifier} +', { col: 'x' })).toMatchObject({ sql: 'x +' });
    const { cached } = q.table();
    expect(clickhouseDialect.parseExpressionOrRaw(cached, 'a +')).toBe(
      cached.syntax.expression('a +'),
    );
    expect(clickhouseDialect.parseExpressionOrRaw(q.uncached, 'a +')).toEqual(
      q.uncached.syntax.expression('a +'),
    );
  });

  it('reports what the tokens of opaque text say', () => {
    const facts = clickhouseDialect.textFacts(
      q.uncached.syntax.statement({
        sql: "SELECT db.tbl.col, count(x), 'a string' FROM {t:Identifier} WHERE `quoted name` = 1",
        parameters: { t: 'spans' },
      }),
    )!;
    expect([...facts.names].filter((name) => /^[A-Za-z]/.test(name)).sort()).toEqual([
      'FROM',
      'SELECT',
      'WHERE',
      'col',
      'count',
      'db',
      'db.tbl.col',
      'quoted name',
      'spans',
      'tbl',
      'x',
    ]);
    expect(facts.names.has('a string')).toBe(false);
    expect(facts.callsAggregate).toBe(true);
    expect(facts.selectsDynamicColumns).toBe(false);
    expect(
      clickhouseDialect.textFacts(q.uncached.syntax.statement('SELECT * FROM t'))
        ?.selectsDynamicColumns,
    ).toBe(true);
    expect(
      clickhouseDialect.textFacts(q.uncached.syntax.statement("SELECT COLUMNS('^a') FROM t"))
        ?.selectsDynamicColumns,
    ).toBe(true);
    expect(
      clickhouseDialect.textFacts(q.uncached.syntax.statement('SELECT a FROM t'))?.callsAggregate,
    ).toBe(false);
  });

  it('reports the tables of text read in its position', () => {
    const read = (sql: string) => ({
      statement: clickhouseDialect.textFacts(q.uncached.syntax.statement(sql))?.tables,
      expression: clickhouseDialect.textFacts(q.uncached.syntax.expression(sql))?.tables,
      relation: clickhouseDialect.textFacts(q.uncached.syntax.relation(sql))?.tables,
      from_clause: clickhouseDialect.textFacts(q.uncached.syntax.fromClause(sql))?.tables,
    });
    // A bare name is a column in an expression and a table in a relation. Relation
    // text holds no alias or join, which `FROM` clause text reads.
    expect(
      Object.fromEntries(
        [
          'WITH c AS (SELECT 1) SELECT a FROM t JOIN u USING (id)',
          't',
          't FINAL',
          'db.t AS x',
          't JOIN u USING (id)',
          'numbers(10)',
          'x IN (SELECT id FROM u SETTINGS a = 1)',
          'quantile(0.5)(x)',
          'SELECT FROM WHERE',
        ].map((sql) => [sql, read(sql)]),
      ),
    ).toEqual({
      'WITH c AS (SELECT 1) SELECT a FROM t JOIN u USING (id)': {
        statement: new Set(['t', 'u']),
        expression: undefined,
        relation: undefined,
        from_clause: undefined,
      },
      t: {
        statement: undefined,
        expression: new Set(),
        relation: new Set(['t']),
        from_clause: new Set(['t']),
      },
      't FINAL': {
        statement: undefined,
        expression: undefined,
        relation: new Set(['t']),
        from_clause: new Set(['t']),
      },
      'db.t AS x': {
        statement: undefined,
        expression: new Set(),
        relation: undefined,
        from_clause: new Set(['t']),
      },
      't JOIN u USING (id)': {
        statement: undefined,
        expression: undefined,
        relation: undefined,
        from_clause: new Set(['t', 'u']),
      },
      'numbers(10)': {
        statement: undefined,
        expression: new Set(),
        relation: new Set(),
        from_clause: new Set(),
      },
      'x IN (SELECT id FROM u SETTINGS a = 1)': {
        statement: undefined,
        expression: new Set(['u']),
        relation: undefined,
        from_clause: undefined,
      },
      'quantile(0.5)(x)': {
        statement: undefined,
        expression: new Set(),
        relation: undefined,
        from_clause: undefined,
      },
      'SELECT FROM WHERE': {
        statement: undefined,
        expression: undefined,
        relation: undefined,
        from_clause: undefined,
      },
    });
  });

  it('has no facts for text it cannot tokenize or whose identifier placeholder is unbound', () => {
    expect(
      clickhouseDialect.textFacts(q.uncached.syntax.statement("SELECT 'unterminated")),
    ).toBeUndefined();
    expect(
      clickhouseDialect.textFacts(q.uncached.syntax.statement('SELECT * FROM {t:Identifier}')),
    ).toBeUndefined();
  });
});

describe('ClickHouse statement settings', () => {
  it('keeps the base dialect unchanged when overriding join behavior', () => {
    const base = new ClickHouseDialect({ join_use_nulls: 0 });
    const type = { value: { integer: { signed: true, bits: 32 } }, nullable: false } as const;
    expect(base.withQuerySettings({})).toBe(base);
    const { cached } = q.table();
    expect(
      base.withQuerySettings({ join_use_nulls: 1 })?.parseExpressionOrThrow(cached, 'a + 1'),
    ).toBe(base.parseExpressionOrThrow(cached, 'a + 1'));
    const nulls = base.withQuerySettings({ join_use_nulls: 1 })!;
    expect(nulls.inMemoryTypeRules.joinNullExtension(type, nulls.inMemoryRuleSettings)).toEqual({
      type: { ...type, nullable: true },
      value: null,
    });
    expect(base.inMemoryTypeRules.joinNullExtension(type, base.inMemoryRuleSettings)).toEqual({
      type,
      value: 0,
    });
  });

  it('returns one dialect for each combination of settings', () => {
    const base = new ClickHouseDialect({ join_use_nulls: 0 });
    const nulls = base.withQuerySettings({ join_use_nulls: true });
    expect(base.withQuerySettings({ join_use_nulls: 1 })).toBe(nulls);
    expect(nulls?.withQuerySettings({ join_use_nulls: 1 })).toBe(nulls);
    expect(base.withQuerySettings({ transform_null_in: 1 })).not.toBe(nulls);
    expect(base.withQuerySettings({ join_use_nulls: 1, transform_null_in: 1 })).toBe(
      nulls?.withQuerySettings({ transform_null_in: 1 }),
    );
  });

  it.each([
    { max_threads: 1 },
    { join_use_nulls: 2 },
    { join_use_nulls: null },
    { join_default_strictness: 'invalid' },
    { join_default_strictness: 'ASOF' },
    { transform_null_in: 'invalid' },
  ])('refuses unmodeled or invalid settings: %j', (settings) => {
    expect(clickhouseDialect.withQuerySettings(settings)).toBeUndefined();
  });

  const unmodeled = [
    'prefer_column_name_to_alias',
    'least_greatest_legacy_null_behavior',
    'limit',
    'offset',
  ];

  it.each(unmodeled.flatMap((name) => [0, '0', false].map((value) => [name, value] as const)))(
    'plans with the default %s: %j',
    (name, value) => {
      const dialect = new ClickHouseDialect({ [name]: value });
      expect(dialect.withQuerySettings({})).toBe(dialect);
    },
  );

  it.each(unmodeled.flatMap((name) => [1, '1', true].map((value) => [name, value] as const)))(
    'refuses a connection that sets %s to %j',
    (name, value) => {
      const dialect = new ClickHouseDialect({ [name]: value });
      expect(dialect.withQuerySettings({})).toBeUndefined();
    },
  );
});

it.each([
  'join_use_nulls',
  'aggregate_functions_null_for_empty',
  'transform_null_in',
  'cast_keep_nullable',
])('normalizes equivalent boolean values for %s', (name) => {
  expect(
    [0, '0', false, 1, '1', true].map((value) =>
      clickhouseDialect.normalizeQuerySetting(name, value),
    ),
  ).toEqual([0, 0, 0, 1, 1, 1]);
  expect(clickhouseDialect.normalizeQuerySetting(name, 'invalid')).toBe('invalid');
});

it('preserves unknown settings and non-boolean setting values', () => {
  expect(clickhouseDialect.normalizeQuerySetting('unknown', true)).toBe(true);
  expect(clickhouseDialect.normalizeQuerySetting('join_default_strictness', 'ALL')).toBe('ALL');
});

it('leaves join_use_nulls unset without a setting and refuses a float join key', () => {
  const unset = new ClickHouseDialect();
  const type = { value: { integer: { signed: true, bits: 64 } }, nullable: false } as const;
  expect({
    required: unset.inMemoryTypeRules.joinNullExtension(type, unset.inMemoryRuleSettings),
    nullable: unset.inMemoryTypeRules.joinNullExtension(
      { ...type, nullable: true },
      unset.inMemoryRuleSettings,
    ),
    float_key: unset.inMemoryTypeRules.joinKey({
      value: { float: { bits: 64 } },
      nullable: false,
    }),
  }).toEqual({
    required: undefined,
    nullable: { type: { ...type, nullable: true }, value: null },
    float_key: false,
  });
});

describe('ClickHouse CASE planning', () => {
  it('marks a WHEN NULL branch as null-matching, tracking ClickHouse ≥ 26.6', () => {
    const schemas = new Map([
      [
        't',
        {
          columns: new Set(['a']),
          unorderable: new Set<string>(),
          scalar_types: new Map([['a', scalarValueType('string', true)]]),
        },
      ],
    ]);
    const { plan } = planInMemoryQuery(
      q.uncached.select({
        from: q.uncached.ident('t'),
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(
              q.uncached.case({
                operand: q.uncached.null(),
                branches: [{ when: q.uncached.null(), then: q.uncached.number(1) }],
                else: q.uncached.number(0),
              }),
            ),
            q.uncached.unqualifiedIdentifier('result'),
          ),
        ],
      }),
      schemas,
      {},
      clickhouseDialect,
    );
    // Under the ClickHouse dialect, `CASE NULL WHEN NULL THEN 1 ELSE 0 END`
    // must plan with `nulls_equal: true` so the in-memory executor returns 1,
    // matching what a ≥ 26.6 server returns.
    expect(inlinedInMemoryFragments(plan)).toMatchObject({
      in_memory: {
        operations: [
          { compute: { columns: [{ expression: { case: { nulls_equal: true } } }] } },
          { project: {} },
        ],
      },
    });
  });
});

describe('ClickHouse in-memory plans of an invocation', () => {
  const columns: Readonly<Record<string, InMemoryValueType>> = {
    s: scalarValueType('string'),
    a: scalarValueType('string'),
    b: scalarValueType('string'),
    n: { value: { integer: { bits: 64, signed: true } }, nullable: false },
    ts: { value: { temporal: { unit: 'millisecond' } }, nullable: false },
  };
  const schemas = new Map([
    [
      'ext',
      {
        columns: new Set(Object.keys(columns)),
        unorderable: new Set<string>(),
        scalar_types: new Map(Object.entries(columns)),
      },
    ],
  ]);
  /** The plan of `SELECT <node> AS r FROM ext` over the columns above, or `undefined` for a remote plan. */
  const plan = (node: QueryExpressionNode) => {
    const { plan: planned } = planInMemoryQuery(
      q.uncached.select({
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(node),
            q.uncached.unqualifiedIdentifier('r'),
          ),
        ],
        from: q.uncached.ident('ext'),
      }),
      schemas,
      {},
      clickhouseDialect,
    );
    return 'remote' in planned ? undefined : inlinedInMemoryFragments(planned);
  };
  const inner = q.template({ value: 'expression' }, ({ value }, tq) =>
    tq.call('toFloat64', [value]),
  );
  const branches = q.template(
    { parts: { list: 'expression' }, n: 'expression', fallback: { optional: 'expression' } },
    ({ parts, n, fallback }, tq) =>
      tq.case({
        branches: [
          {
            when: tq.isNull(inner.nest({ value: n })),
            then: tq.call('concat', [tq.ident('s'), parts]),
          },
        ],
        else: fallback,
      }),
  );
  const membership = q.template({ parts: { list: 'expression' } }, ({ parts }, tq) =>
    tq.in(tq.ident('s'), { values: { expressions: [tq.string('b'), parts] } }),
  );
  const shifted = q.template({ ts: 'expression' }, ({ ts }, tq) =>
    tq.binary(ts, { add: {} }, tq.interval(1, 'hour')),
  );

  it('plans list, optional and nested slots as the bound tree plans, without building it', () => {
    const parts = [q.uncached.ident('a'), q.uncached.ident('b')];
    const invocations: QueryExpressionNode[] = [
      branches.bind({ parts, n: q.uncached.ident('n'), fallback: undefined }),
      branches.bind({ parts, n: q.uncached.ident('n'), fallback: q.uncached.ident('a') }),
      membership.bind({ parts: [q.uncached.string('c'), q.uncached.string('d')] }),
      shifted.bind({ ts: q.uncached.ident('ts') }),
    ];
    const expanded = invocations.map((invocation) => plan(expandInvocations(invocation)));
    const builds = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const plans = invocations.map((invocation) => plan(invocation));
    expect({ plans, builds: builds.mock.calls.length }).toEqual({ plans: expanded, builds: 0 });
    builds.mockRestore();
    expect(plans.map((planned) => planned !== undefined)).toEqual([true, true, true, true]);
  });
});

describe('ClickHouse statement readings', () => {
  it('parses each statement text of a table once and shares its node', () => {
    const { cached } = q.table();
    const parse = vi.spyOn(telemetry, 'measureQueryParse');
    const sql = 'SELECT statement_parses_test FROM logs';
    const first = clickhouseDialect.parseOrThrow(cached, sql);
    const second = clickhouseDialect.parseOrRaw(cached, sql);
    expect({ same: first === second, parses: parse.mock.calls.length }).toEqual({
      same: true,
      parses: 1,
    });
    parse.mockRestore();
  });

  it('reduces the shared parse with bound values on each call, without caching their nodes', () => {
    const parse = vi.spyOn(telemetry, 'measureQueryParse');
    const sql = 'SELECT 1 FROM logs WHERE id = {statement_parses_id:Int64}';
    const { cached } = q.table();
    const first = clickhouseDialect.parseOrThrow(cached, sql, { statement_parses_id: 1 });
    const second = clickhouseDialect.parseOrThrow(cached, sql, { statement_parses_id: 2 });
    const unbound = clickhouseDialect.parseOrThrow(cached, sql);
    expect({
      parses: parse.mock.calls.length,
      distinct: new Set([first, second, unbound]).size,
      values: [
        clickhouseDialect.render(first).parameters,
        clickhouseDialect.render(second).parameters,
      ],
    }).toEqual({
      parses: 1,
      distinct: 3,
      values: [{ qp0: 1 }, { qp0: 2 }],
    });
    parse.mockRestore();
  });

  it('parses a text without builders on each call', () => {
    const parse = vi.spyOn(telemetry, 'measureQueryParse');
    const sql = 'SELECT statement_parses_unowned FROM logs';
    const first = clickhouseDialect.parseOrThrow(q.uncached, sql);
    const second = clickhouseDialect.parseOrThrow(q.uncached, sql);
    expect({ same: first === second, parses: parse.mock.calls.length }).toEqual({
      same: false,
      parses: 2,
    });
    parse.mockRestore();
  });

  it('throws the error of a text that does not parse on every call', () => {
    const sql = 'SELECT FROM WHERE statement_parses_error';
    expect(
      [
        () => clickhouseDialect.parseOrThrow(q.uncached, sql),
        () => clickhouseDialect.parseOrThrow(q.uncached, sql),
      ].map((parse) => {
        try {
          parse();
          return undefined;
        } catch (error) {
          return QueryParseError.is(error);
        }
      }),
    ).toEqual([true, true]);
  });
});
