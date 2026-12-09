import { describe, expect, it } from 'vitest';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { ClickHouseExpression, ClickHouseQueryExpression, ClickHouseSelect } from './ast.ts';
import { SQLParseError } from './parse_error.ts';
import {
  parse,
  parseExpression,
  parseExpressionSyntax,
  parseGroupingElementSyntax,
  parseNameSyntax,
  parseFromClause,
  parseFromClauseSyntax,
  parseRelationSyntax,
  parseSortItemSyntax,
  parseStatementSyntax,
  parseTypeNameSyntax,
} from './parser.ts';
import { withoutSpans } from './testing/without_spans.ts';

const id = (...parts: string[]): ClickHouseExpression => ({ identifier: { parts } });
const num = (text: string): ClickHouseExpression => ({ number: { text } });
const str = (text: string): ClickHouseExpression => ({ string: { text } });
const op = (name: string, ...args: ClickHouseExpression[]): ClickHouseExpression => ({
  call: { name, args, operator: true },
});

function statement(sql: string): ClickHouseQueryExpression {
  return withoutSpans(parse(sql));
}

function expression(sql: string): ClickHouseExpression {
  return withoutSpans(parseExpression(sql));
}

/** Returns the statement's SELECT node for clause-level assertions. */
function selectOf(sql: string): ClickHouseSelect {
  const node = statement(sql);
  if (!('select' in node)) {
    throw new Error(`not a select: ${sql}`);
  }
  return node.select;
}

function limitOf(sql: string): ClickHouseSelect['limit'] {
  return selectOf(sql).limit;
}

describe('parse', () => {
  it('reads every clause of a select', () => {
    expect(
      statement(
        'WITH 1 AS one, c AS (SELECT 2) SELECT DISTINCT a, b AS bee FROM db.t AS x FINAL SAMPLE 0.1 PREWHERE p WHERE w GROUP BY a HAVING h QUALIFY q ORDER BY a DESC NULLS LAST LIMIT 1, 2 BY a LIMIT 5, 10 WITH TIES SETTINGS max_threads = 1 FORMAT JSON',
      ),
    ).toEqual({
      select: {
        with: {
          items: [
            { scalar: { expression: num('1'), alias: 'one' } },
            { cte: { name: 'c', query: { select: { items: [num('2')] } } } },
          ],
        },
        distinct: {},
        items: [id('a'), { aliased: { expression: id('b'), alias: 'bee' } }],
        from: {
          table: {
            name: { parts: ['db', 't'] },
            alias: 'x',
            final: true,
            sample: { ratio: num('0.1') },
          },
        },
        prewhere: id('p'),
        where: id('w'),
        group_by: { items: [id('a')] },
        having: id('h'),
        qualify: id('q'),
        order_by: [{ expression: id('a'), direction: 'desc', nulls: 'last' }],
        limit_by: { count: num('2'), offset: num('1'), by: [id('a')] },
        limit: { rows: { count: num('10'), with_ties: true } },
        offset: num('5'),
        settings: [{ name: 'max_threads', value: num('1') }],
        format: { name: 'JSON' },
      },
    });
  });

  it('keeps the join chain in source order, ARRAY JOIN included', () => {
    expect(
      statement('SELECT 1 FROM t ARRAY JOIN arr AS a GLOBAL ANY LEFT JOIN u USING (k), v'),
    ).toEqual({
      select: {
        items: [num('1')],
        from: {
          join: {
            left: {
              join: {
                left: {
                  array_join: {
                    left: { table: { name: { parts: ['t'] } } },
                    items: [{ aliased: { expression: id('arr'), alias: 'a' } }],
                  },
                },
                right: { table: { name: { parts: ['u'] } } },
                kind: 'left',
                strictness: 'any',
                locality: 'global',
                using: [id('k')],
              },
            },
            right: { table: { name: { parts: ['v'] } } },
            kind: 'comma',
          },
        },
      },
    });
  });

  it('reads a parenthesised join group as the derived table ClickHouse makes of it', () => {
    expect(statement('SELECT 1 FROM (a JOIN b USING x) AS j')).toEqual({
      select: {
        items: [num('1')],
        from: {
          derived: {
            query: {
              select: {
                items: [{ star: {} }],
                from: {
                  join: {
                    left: { table: { name: { parts: ['a'] } } },
                    right: { table: { name: { parts: ['b'] } } },
                    kind: 'inner',
                    using: [id('x')],
                  },
                },
              },
            },
            alias: 'j',
          },
        },
      },
    });
  });

  it('keeps a union chain flat and a parenthesised chain nested', () => {
    expect(statement('SELECT 1 UNION ALL SELECT 2 INTERSECT DISTINCT SELECT 3')).toEqual({
      set_operation: {
        first: { select: { items: [num('1')] } },
        rest: [
          { operator: 'union', quantifier: 'all', query: { select: { items: [num('2')] } } },
          {
            operator: 'intersect',
            quantifier: 'distinct',
            query: { select: { items: [num('3')] } },
          },
        ],
      },
    });
    expect(statement('(SELECT 1 UNION ALL SELECT 2) UNION ALL SELECT 3')).toEqual({
      set_operation: {
        first: {
          set_operation: {
            first: { select: { items: [num('1')] } },
            rest: [
              { operator: 'union', quantifier: 'all', query: { select: { items: [num('2')] } } },
            ],
          },
        },
        rest: [{ operator: 'union', quantifier: 'all', query: { select: { items: [num('3')] } } }],
      },
    });
    expect(statement('(SELECT 1)')).toEqual({ select: { items: [num('1')] } });
  });

  it('normalises the FROM-first, TOP and ROLLUP spellings', () => {
    expect(statement('FROM t SELECT TOP 5 a GROUP BY ROLLUP(a) WITH TOTALS')).toEqual({
      select: {
        items: [id('a')],
        from: { table: { name: { parts: ['t'] } } },
        limit: { rows: { count: num('5') } },
        group_by: { items: [id('a')] },
        with_rollup: true,
        with_totals: true,
      },
    });
    expect(statement('FROM t')).toEqual({
      select: { items: [{ star: {} }], from: { table: { name: { parts: ['t'] } } } },
    });
  });

  it('reads parenthesized from expressions as columns when a table does not follow', () => {
    // ClickHouse 26.9 reads `from` as a column when a keyword operator follows the column.
    expect(
      [
        'SELECT (from IN (1))',
        'SELECT (from IS NULL)',
        'SELECT (from + 1)',
        'SELECT (from)',
        'SELECT f(from IN (1))',
      ].map((sql) => selectOf(sql).items[0]),
    ).toEqual([
      op('in', id('from'), { tuple: { items: [num('1')] } }),
      op('isNull', id('from')),
      op('plus', id('from'), num('1')),
      id('from'),
      { call: { name: 'f', args: [op('in', id('from'), { tuple: { items: [num('1')] } })] } },
    ]);
    for (const sql of ['SELECT (from t)', 'SELECT (from AND)', 'SELECT 1 IN (from t)']) {
      expect(JSON.stringify(selectOf(sql).items), sql).toContain('"subquery"');
    }
  });

  it('reads nested parenthesized from expressions in linear time', () => {
    // A trial parse per nesting level without a cache doubles the work per level.
    const levels = 200;
    const sql = `SELECT ${'(from IN '.repeat(levels)}1${')'.repeat(levels)}`;
    let node = selectOf(sql).items[0]!;
    let depth = 0;
    while ('call' in node && node.call.name === 'in') {
      depth++;
      const tuple = node.call.args[1]!;
      node = 'tuple' in tuple ? tuple.tuple.items[0]! : tuple;
    }
    expect({ depth, innermost: node }).toEqual({ depth: levels, innermost: num('1') });
  });

  it('restores the nesting depth after a failed trial parse', () => {
    // Each `(from AND)` fails as an expression; a depth leak would exceed maxDepth.
    const sql = `SELECT ${Array.from({ length: 50 }, () => '(from AND)').join(', ')}`;
    const node = parse(sql, { maxDepth: 10 });
    expect('select' in node && node.select.items).toHaveLength(50);
  });

  it('reads ORDER BY ALL and LIMIT BY ALL as clauses, and a quoted ALL as a column', () => {
    expect(statement('SELECT 1 FROM t ORDER BY ALL DESC LIMIT 1 BY ALL')).toEqual({
      select: {
        items: [num('1')],
        from: { table: { name: { parts: ['t'] } } },
        order_by_all: { direction: 'desc' },
        limit_by: { count: num('1'), by: { all: {} } },
      },
    });
    expect(statement('SELECT 1 FROM t ORDER BY `ALL`')).toEqual({
      select: {
        items: [num('1')],
        from: { table: { name: { parts: ['t'] } } },
        order_by: [{ expression: id('ALL') }],
      },
    });
  });

  it('keeps a statement it does not model opaque inside a subquery', () => {
    expect(statement('SELECT 1 FROM (EXPLAIN SELECT 1) AS e')).toEqual({
      select: {
        items: [num('1')],
        from: { derived: { query: { raw: { sql: 'EXPLAIN SELECT 1' } }, alias: 'e' } },
      },
    });
  });

  it('reads clause words as columns when they are followed by a comma or an operator', () => {
    expect(statement('SELECT from, group + 1, settings, format FROM t')).toEqual({
      select: {
        items: [id('from'), op('plus', id('group'), num('1')), id('settings'), id('format')],
        from: { table: { name: { parts: ['t'] } } },
      },
    });
  });
});

describe('parseExpression', () => {
  it('reads operators as ClickHouse function calls with their priorities', () => {
    expect(expression('a = b AND c OR NOT d')).toEqual(
      op('or', op('and', op('equals', id('a'), id('b')), id('c')), op('not', id('d'))),
    );
    expect(expression('-x * 2 + y')).toEqual(
      op('plus', op('multiply', op('negate', id('x')), num('2')), id('y')),
    );
    expect(expression('a AND b AND c')).toEqual(op('and', id('a'), id('b'), id('c')));
    expect(expression('(a AND b) AND c')).toEqual(op('and', op('and', id('a'), id('b')), id('c')));
    expect(expression('x IN (1, 2)')).toEqual(
      op('in', id('x'), { tuple: { items: [num('1'), num('2')] } }),
    );
    expect(expression('x IN 1 + 2')).toEqual(op('in', id('x'), op('plus', num('1'), num('2'))));
    expect(expression("-ts AT TIME ZONE 'UTC'")).toEqual(
      op('toTimeZone', op('negate', id('ts')), str("'UTC'")),
    );
    expect(expression('x NOT IN a.b AND y')).toEqual(
      op('and', op('notIn', id('x'), id('a', 'b')), id('y')),
    );
    expect(expression('a IS NOT NULL')).toEqual(op('isNotNull', id('a')));
    expect(expression('c ? 1 : 0')).toEqual(op('if', id('c'), num('1'), num('0')));
  });

  it('reads postfix syntax as the calls ClickHouse makes of it', () => {
    expect(expression('arr[1]')).toEqual(op('arrayElement', id('arr'), num('1')));
    expect(expression('f(x).name')).toEqual(
      op('tupleElement', { call: { name: 'f', args: [id('x')] } }, str("'name'")),
    );
    expect(expression('t.a.b')).toEqual(id('t', 'a', 'b'));
    expect(expression('-1::Int8')).toEqual({
      cast: { expression: num('-1'), type: 'Int8', operator: true },
    });
    expect(expression('-x::Int8')).toEqual(
      op('negate', { cast: { expression: id('x'), type: 'Int8', operator: true } }),
    );
  });

  it('keeps the syntax ClickHouse desugars only after parsing', () => {
    expect(expression('a BETWEEN 1 AND 2')).toEqual({
      between: { expression: id('a'), lower: num('1'), upper: num('2') },
    });
    expect(expression('CASE x WHEN 1 THEN 2 ELSE 3 END')).toEqual({
      case: { operand: id('x'), branches: [{ when: num('1'), then: num('2') }], else: num('3') },
    });
    expect(expression('CAST(x AS Nullable(String))')).toEqual({
      cast: { expression: id('x'), type: 'Nullable(String)' },
    });
    expect(expression('INTERVAL 1 DAY')).toEqual({ interval: { value: num('1'), unit: 'DAY' } });
    expect(expression('EXTRACT(YEAR FROM d)')).toEqual({
      extract: { unit: 'YEAR', expression: id('d') },
    });
    expect(expression('arrayMap(x -> x + 1, arr)')).toEqual({
      call: {
        name: 'arrayMap',
        args: [{ lambda: { params: ['x'], body: op('plus', id('x'), num('1')) } }, id('arr')],
      },
    });
    expect(expression('arrayFold(acc, x -> acc + x, arr, 0)')).toEqual({
      call: {
        name: 'arrayFold',
        args: [
          { lambda: { params: ['acc', 'x'], body: op('plus', id('acc'), id('x')) } },
          id('arr'),
          num('0'),
        ],
      },
    });
  });

  it('reads the parts of a call', () => {
    expect(
      expression(
        'quantile(0.5)(DISTINCT x) FILTER (WHERE y) OVER (PARTITION BY p ORDER BY o ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)',
      ),
    ).toEqual({
      call: {
        name: 'quantile',
        parameters: [num('0.5')],
        distinct: true,
        args: [id('x')],
        filter: id('y'),
        over: {
          partition_by: [id('p')],
          order_by: [{ expression: id('o') }],
          frame: {
            unit: 'rows',
            start: { preceding: { offset: num('1') } },
            end: { current_row: {} },
          },
        },
      },
    });
    expect(expression('count(*)')).toEqual({ call: { name: 'count', args: [{ star: {} }] } });
    expect(expression('first_value(x) IGNORE NULLS OVER w')).toEqual({
      call: { name: 'first_value', args: [id('x')], nulls: 'ignore', over: 'w' },
    });
  });

  it('decodes quoted names and keeps literals as written', () => {
    expect(expression('`a b`."c""d"')).toEqual(id('a b', 'c"d'));
    expect(expression("'it''s'")).toEqual(str("'it''s'"));
    expect(expression('{p:Array(String)}')).toEqual({
      param: { name: 'p', type: 'Array(String)' },
    });
    expect(expression('{db:Identifier}.t')).toEqual({
      identifier: { parts: [{ name: 'db', type: 'Identifier' }, 't'] },
    });
    expect(expression('json.a[].b.:Int64')).toEqual(id('json', 'a[]', 'b', ':Int64'));
  });

  it('reads star transformers and COLUMNS matchers', () => {
    expect(expression('* EXCEPT STRICT (a, b) REPLACE (1 AS a) APPLY (sum)')).toEqual({
      star: {
        transformers: [
          { except: { strict: true, match: { names: [{ parts: ['a'] }, { parts: ['b'] }] } } },
          { replace: { items: [{ expression: num('1'), name: 'a' }] } },
          { apply: { expression: id('sum') } },
        ],
      },
    });
    expect(expression("t.COLUMNS('^a') EXCEPT (b)")).toEqual({
      columns: {
        qualifier: { parts: ['t'] },
        match: { pattern: str("'^a'") },
        transformers: [{ except: { match: { names: [{ parts: ['b'] }] } } }],
      },
    });
  });
});

describe('strictness', () => {
  it.each([
    ['SELECT * FRO t', 'unexpected trailing input'],
    ['SELECT * FROM t WHERE', 'expected an expression'],
    ['SELCT 1', 'expected SELECT'],
    ['SELECT a FROM t; SELECT b FROM t', 'unexpected trailing input'],
    ['(SELECT 1) ORDER BY x', 'unexpected trailing input'],
    ["SELECT 'open", 'unrecognized token'],
    ["SELECT {'a': 1}", 'expected a parameter name'],
  ])('rejects %s', (sql, message) => {
    expect(() => parse(sql)).toThrowError(SQLParseError);
    expect(() => parse(sql)).toThrowError(message);
  });

  it('reports the offset the parse stopped at', () => {
    try {
      parse('SELECT a FROM t WHERE');
      expect.unreachable();
    } catch (error) {
      expect(SQLParseError.is(error)).toBe(true);
      expect((error as SQLParseError).offset).toBe(21);
      expect((error as SQLParseError).position()).toEqual({
        line: 1,
        column: 22,
        lineText: 'SELECT a FROM t WHERE',
      });
    }
  });

  it('returns the fields of the syntax error that the throwing entry points report', () => {
    const results = [
      parseStatementSyntax('SELECT a FROM t WHERE'),
      parseStatementSyntax("SELECT 'open"),
      parseExpressionSyntax('a +'),
      parseFromClauseSyntax('t JOIN'),
      parseStatementSyntax('SELECT (a, (SELECT 1)) FROM t'),
    ];
    expect(results.map((result) => ('failure' in result ? result.failure : 'tree'))).toEqual([
      { reason: 'expected an expression', source: 'SELECT a FROM t WHERE', offset: 21 },
      { reason: 'unrecognized token', source: "SELECT 'open", offset: 7 },
      { reason: 'expected an expression', source: 'a +', offset: 3 },
      { reason: 'expected an identifier', source: 't JOIN', offset: 6 },
      'tree',
    ]);
    expect(() => parseFromClause('t JOIN')).toThrowError('expected an identifier at offset 6');
  });

  it('bounds nesting by a counter rather than the stack', () => {
    const deep = `SELECT ${'('.repeat(300)}1${')'.repeat(300)}`;
    expect(() => parse(deep)).toThrowError('nesting deeper than 256');
    expect(() => parse(deep, { maxDepth: 1000 })).not.toThrow();
  });
});

describe('spans', () => {
  it('cover the source each node was read from', () => {
    const sql = 'SELECT a + 1 AS s FROM t WHERE b > 2';
    const ast = parse(sql);
    const text = (span: readonly [number, number] | undefined): string =>
      sql.slice(span![0], span![1]);
    expect(text(ast.span)).toBe(sql);
    if (!('select' in ast)) {
      throw new Error('expected a select');
    }
    const item = ast.select.items[0]!;
    expect(text(item.span)).toBe('a + 1 AS s');
    expect('aliased' in item && text(item.aliased.expression.span)).toBe('a + 1');
    expect(text(ast.select.from!.span)).toBe('t');
    expect(text(ast.select.where!.span)).toBe('b > 2');
  });
});

describe('parseRelationSyntax', () => {
  it('reads one table reference and rejects an alias or a join', () => {
    const texts = [
      'db.t FINAL SAMPLE 0.1',
      'numbers(10)',
      '(SELECT 1)',
      'numbers(10) AS n',
      't x',
      'a JOIN b ON a.k = b.k',
      'a, b',
      't ARRAY JOIN arr',
      '(a JOIN b ON a.k = b.k)',
    ];
    expect(
      Object.fromEntries(
        texts.map((text) => {
          const result = parseRelationSyntax(text);
          return [text, 'failure' in result ? result.failure : 'tree'];
        }),
      ),
    ).toEqual({
      'db.t FINAL SAMPLE 0.1': 'tree',
      'numbers(10)': 'tree',
      '(SELECT 1)': 'tree',
      'numbers(10) AS n': {
        reason: 'a table reference holds no alias',
        source: 'numbers(10) AS n',
        offset: 12,
      },
      't x': { reason: 'a table reference holds no alias', source: 't x', offset: 2 },
      'a JOIN b ON a.k = b.k': {
        reason: 'a table reference holds no join',
        source: 'a JOIN b ON a.k = b.k',
        offset: 2,
      },
      'a, b': { reason: 'a table reference holds no join', source: 'a, b', offset: 1 },
      't ARRAY JOIN arr': {
        reason: 'a table reference holds no join',
        source: 't ARRAY JOIN arr',
        offset: 2,
      },
      '(a JOIN b ON a.k = b.k)': {
        reason: 'a table reference holds no join',
        source: '(a JOIN b ON a.k = b.k)',
        offset: 1,
      },
    });
  });
});

describe('parseTypeNameSyntax', () => {
  it('reads one data type and rejects anything before or after it', () => {
    const types = [
      'String',
      "DateTime64(9, 'UTC')",
      'Map(LowCardinality(String), String)',
      'Nullable(Decimal(18, 4))',
      "Enum8('ok' = 1, 'error' = 2)",
      'Tuple(name String, value Float64)',
      'Nested(Timestamp DateTime64(9), Name LowCardinality(String))',
      'DOUBLE PRECISION',
      'JSON(a.b UInt32, SKIP a.c)',
    ];
    const refused = [
      '',
      '1',
      'Map(String',
      'String CODEC(ZSTD(1))',
      'String DEFAULT 1',
      'String, UInt8',
    ];
    expect(
      Object.fromEntries(
        [...types, ...refused].map((text) => {
          const result = parseTypeNameSyntax(text);
          return [
            text,
            'failure' in result
              ? `${result.failure.reason} at ${result.failure.offset}`
              : result.tree,
          ];
        }),
      ),
    ).toEqual({
      ...Object.fromEntries(types.map((type) => [type, type])),
      '': 'expected a type name at 0',
      '1': 'expected a type name at 0',
      'Map(String': 'expected ) at 10',
      'String CODEC(ZSTD(1))': 'unexpected trailing input at 7',
      'String DEFAULT 1': 'unexpected trailing input at 7',
      'String, UInt8': 'unexpected trailing input at 6',
    });
  });
});

describe('parseFromClause', () => {
  it('reads what may follow FROM', () => {
    expect(withoutSpans(parseFromClause('numbers(10) AS n JOIN t ON n.number = t.id'))).toEqual({
      join: {
        left: { table_function: { name: 'numbers', args: [num('10')], alias: 'n' } },
        right: { table: { name: { parts: ['t'] } } },
        kind: 'inner',
        on: op('equals', id('n', 'number'), id('t', 'id')),
      },
    });
  });
});

describe('parse LIMIT ranges', () => {
  it('reads every spelling of a boundary condition', () => {
    expect(
      [
        'SELECT 1 FROM t LIMIT 5 AFTER status >= 500',
        'SELECT 1 FROM t LIMIT 3 AFTER status >= 500 ALL',
        'SELECT 1 FROM t LIMIT 100 AFTER status >= 500 UNTIL status < 500',
        'SELECT 1 FROM t LIMIT 100 AFTER status >= 500 ALL UNTIL status < 500',
        'SELECT 1 FROM t LIMIT AFTER status >= 500',
        'SELECT 1 FROM t LIMIT UNTIL number >= 3',
        'SELECT 1 FROM t LIMIT 2 UNTIL number >= 3',
      ].map(limitOf),
    ).toEqual([
      {
        after: {
          bound: { count: num('5') },
          start: op('greaterOrEquals', id('status'), num('500')),
        },
      },
      {
        after: {
          bound: { count: num('3') },
          start: op('greaterOrEquals', id('status'), num('500')),
          all: true,
        },
      },
      {
        after: {
          bound: { count: num('100') },
          start: op('greaterOrEquals', id('status'), num('500')),
          until: op('less', id('status'), num('500')),
        },
      },
      {
        after: {
          bound: { count: num('100') },
          start: op('greaterOrEquals', id('status'), num('500')),
          all: true,
          until: op('less', id('status'), num('500')),
        },
      },
      { after: { start: op('greaterOrEquals', id('status'), num('500')) } },
      { until: { end: op('greaterOrEquals', id('number'), num('3')) } },
      { until: { bound: { count: num('2') }, end: op('greaterOrEquals', id('number'), num('3')) } },
    ]);
  });

  it('takes AFTER and UNTIL as row counts when no boundary expression follows', () => {
    expect(
      [
        'SELECT 1 FROM t LIMIT after',
        'SELECT 1 FROM t LIMIT until WITH TIES',
        'SELECT 1 FROM t LIMIT (after(2))',
      ].map(limitOf),
    ).toEqual([
      { rows: { count: id('after') } },
      { rows: { count: id('until'), with_ties: true } },
      { rows: { count: { call: { name: 'after', args: [num('2')] } } } },
    ]);
    // ClickHouse lets the keyword win where both readings are possible.
    expect(limitOf('SELECT 1 FROM t LIMIT after(2)')).toEqual({ after: { start: num('2') } });
    expect(limitOf('SELECT 1 FROM t LIMIT after BY x')).toEqual(undefined);
  });

  it('applies a range to the rows LIMIT BY keeps', () => {
    expect(selectOf('SELECT 1 FROM t LIMIT 1 BY x LIMIT 3 AFTER c').limit_by).toEqual({
      count: num('1'),
      by: [id('x')],
    });
    expect(limitOf('SELECT 1 FROM t LIMIT 1 BY x LIMIT 3 AFTER c')).toEqual({
      after: { bound: { count: num('3') }, start: id('c') },
    });
  });

  it('keeps the offset ClickHouse writes in the LIMIT head, not in select.offset', () => {
    // ClickHouse parses both spellings and rejects the combination at
    // execution, with NOT_IMPLEMENTED.
    for (const sql of [
      'SELECT 1 FROM t LIMIT 2, 5 AFTER c',
      'SELECT 1 FROM t LIMIT 5 OFFSET 2 AFTER c',
    ]) {
      expect(limitOf(sql), sql).toEqual({
        after: { bound: { count: num('5'), offset: num('2') }, start: id('c') },
      });
      expect(selectOf(sql).offset, sql).toBeUndefined();
    }
    expect(limitOf('SELECT 1 FROM t LIMIT 2, 5 UNTIL c')).toEqual({
      until: { bound: { count: num('5'), offset: num('2') }, end: id('c') },
    });
  });

  it('keeps WITH TIES written before the boundary on the LIMIT head', () => {
    // ClickHouse 26.9 parses this form and rejects it when the query runs.
    expect(
      [
        'SELECT 1 FROM t LIMIT 3 WITH TIES AFTER c',
        'SELECT 1 FROM t LIMIT 2, 3 WITH TIES UNTIL c',
        'SELECT 1 FROM t LIMIT 3 OFFSET 2 WITH TIES AFTER c',
      ].map(limitOf),
    ).toEqual([
      { after: { bound: { count: num('3'), with_ties: true }, start: id('c') } },
      { until: { bound: { count: num('3'), offset: num('2'), with_ties: true }, end: id('c') } },
      {
        after: { bound: { count: num('3'), offset: num('2'), with_ties: true }, start: id('c') },
      },
    ]);
  });

  it('reads a row count named after or until in front of every trailing clause', () => {
    for (const [sql, expected] of [
      ['SELECT 1 FROM t LIMIT after FORMAT JSON', 'JSON'],
      ['SELECT 1 FROM t LIMIT until FORMAT TSVRaw', 'TSVRaw'],
    ] as const) {
      expect(limitOf(sql), sql).toEqual({
        rows: { count: id(sql.includes('after') ? 'after' : 'until') },
      });
      expect(selectOf(sql).format, sql).toEqual({ name: expected });
    }
    expect(limitOf("SELECT 1 FROM t LIMIT after INTO OUTFILE '/x'")).toEqual({
      rows: { count: id('after') },
    });
    expect(limitOf('SELECT 1 FROM t LIMIT after SETTINGS a = 1')).toEqual({
      rows: { count: id('after') },
    });
  });

  it('reads an explicit alias on every LIMIT, OFFSET and boundary value', () => {
    const aliased = (expression: ClickHouseExpression, alias: string): ClickHouseExpression => ({
      aliased: { expression, alias },
    });
    expect(
      [
        'SELECT 1 FROM t LIMIT 2 AS o, 3 AS n',
        'SELECT 1 FROM t LIMIT 2 AS n AFTER c AS s ALL UNTIL d AS e',
        'SELECT 1 FROM t LIMIT UNTIL d AS e',
        'SELECT 1 FROM t LIMIT after AS x',
      ].map(limitOf),
    ).toEqual([
      { rows: { count: aliased(num('3'), 'n') } },
      {
        after: {
          bound: { count: aliased(num('2'), 'n') },
          start: aliased(id('c'), 's'),
          all: true,
          until: aliased(id('d'), 'e'),
        },
      },
      { until: { end: aliased(id('d'), 'e') } },
      { rows: { count: aliased(id('after'), 'x') } },
    ]);
    expect(selectOf('SELECT 1 FROM t LIMIT 3 OFFSET 2 AS o').offset).toEqual(
      aliased(num('2'), 'o'),
    );
    expect(selectOf('SELECT 1 FROM t ORDER BY a OFFSET 2 AS o').offset).toEqual(
      aliased(num('2'), 'o'),
    );
    expect(limitOf('SELECT 1 FROM t ORDER BY a FETCH FIRST 3 AS n ROWS ONLY')).toEqual({
      rows: { count: aliased(num('3'), 'n') },
    });
    expect(selectOf('SELECT 1 FROM t LIMIT 1 AS k OFFSET 2 AS o BY a').limit_by).toEqual({
      count: aliased(num('1'), 'k'),
      offset: aliased(num('2'), 'o'),
      by: [id('a')],
    });
    // ClickHouse accepts only an explicit `AS` here.
    expect(() => parse('SELECT 1 FROM t LIMIT 3 n')).toThrow(SQLParseError);
  });

  it('rejects a range written where the grammar has no room for one', () => {
    for (const sql of [
      'SELECT 1 FROM t LIMIT 5 AFTER c WITH TIES',
      'SELECT 1 FROM t LIMIT 5 AFTER c OFFSET 2',
      'SELECT 1 FROM t OFFSET 2 LIMIT 5 AFTER c',
      'SELECT 1 FROM t OFFSET 2 LIMIT AFTER c',
      'SELECT 1 FROM t LIMIT OFFSET 2 AFTER c',
      'SELECT 1 FROM t LIMIT 5 UNTIL',
    ]) {
      expect(() => parse(sql), sql).toThrow(SQLParseError);
    }
  });
});

describe('node accounting', () => {
  it('records AST nodes by kind and repeated parse texts', () => {
    const accounting = enableNodeAccounting();
    try {
      parse('SELECT a + 1 FROM t');
      parse('SELECT a + 1 FROM t');
      parseExpression('b');
      const report = accounting.report();
      const line = (site: string) => Number(site.slice(site.lastIndexOf(':') + 1));
      const first = line(report.parseSites[0]!.site);
      expect(
        report.parseSites.map(({ site, caller, ...counts }) => ({
          site: `${site.slice(0, site.lastIndexOf(':'))} +${line(site) - first}`,
          sameCaller: caller === site,
          ...counts,
        })),
      ).toEqual([
        {
          site: 'packages/clickhouse-sql/src/shared/parser.test.ts +0',
          sameCaller: true,
          position: 'statement',
          parses: 1,
          distinct: 1,
          repeats: 0,
        },
        {
          site: 'packages/clickhouse-sql/src/shared/parser.test.ts +1',
          sameCaller: true,
          position: 'statement',
          parses: 1,
          distinct: 1,
          repeats: 1,
        },
        {
          site: 'packages/clickhouse-sql/src/shared/parser.test.ts +2',
          sameCaller: true,
          position: 'expression',
          parses: 1,
          distinct: 1,
          repeats: 0,
        },
      ]);
      expect({ ...report, parseSites: [] }).toEqual({
        summary: { constructions: 0, distinct: 0, repeats: 0, unkeyed: 0 },
        totals: [],
        sites: [],
        methods: [],
        methodSites: [],
        lookups: [],
        traversals: [],
        rewrites: [],
        ast: [
          { kind: 'identifier', constructions: 3 },
          { kind: 'call', constructions: 2 },
          { kind: 'number', constructions: 2 },
          { kind: 'select', constructions: 2 },
          { kind: 'table', constructions: 2 },
        ],
        parses: [
          { position: 'statement', parses: 2, repeats: 1 },
          { position: 'expression', parses: 1, repeats: 0 },
        ],
        parseSites: [],
        decodes: [],
      });
    } finally {
      disableNodeAccounting();
    }
  });
});

describe('position grammars', () => {
  /** The tree of a syntax without spans, or the offset of its failure. */
  const read = <T>(syntax: { tree: T } | { failure: { offset: number } }) =>
    'tree' in syntax ? withoutSpans(syntax.tree) : { offset: syntax.failure.offset };

  it('reads one ORDER BY item with its modifiers', () => {
    expect({
      plain: read(parseSortItemSyntax('a')),
      modifiers: read(parseSortItemSyntax("b DESC NULLS FIRST COLLATE 'en'")),
      fill: read(parseSortItemSyntax('t WITH FILL FROM 1 TO 10 STEP 2')),
      list: read(parseSortItemSyntax('a, b')),
      statement: read(parseSortItemSyntax('SELECT 1')),
    }).toEqual({
      plain: { expression: id('a') },
      modifiers: { expression: id('b'), direction: 'desc', nulls: 'first', collate: str("'en'") },
      fill: { expression: id('t'), fill: { from: num('1'), to: num('10'), step: num('2') } },
      list: { offset: 1 },
      statement: { offset: 7 },
    });
  });

  it('reads one GROUP BY element', () => {
    expect({
      expression: read(parseGroupingElementSyntax('a + 1')),
      rollup: read(parseGroupingElementSyntax('ROLLUP(a, b)')),
      cube: read(parseGroupingElementSyntax('CUBE(a)')),
      sets: read(parseGroupingElementSyntax('GROUPING SETS ((a, b), (a), ())')),
      list: read(parseGroupingElementSyntax('a, b')),
    }).toEqual({
      expression: { expression: op('plus', id('a'), num('1')) },
      rollup: { rollup: [id('a'), id('b')] },
      cube: { cube: [id('a')] },
      sets: { grouping_sets: [[id('a'), id('b')], [id('a')], []] },
      list: { offset: 1 },
    });
  });

  it('reads a name, including an identifier placeholder, and nothing else', () => {
    expect({
      plain: read(parseNameSyntax('events')),
      qualified: read(parseNameSyntax('db.`my table`')),
      placeholder: read(parseNameSyntax('{t:Identifier}')),
      qualifiedPlaceholder: read(parseNameSyntax('{db:Identifier}.events')),
      expression: read(parseNameSyntax('a + 1')),
      call: read(parseNameSyntax('numbers(10)')),
    }).toEqual({
      plain: { parts: ['events'] },
      qualified: { parts: ['db', 'my table'] },
      placeholder: { parts: [{ name: 't', type: 'Identifier' }] },
      qualifiedPlaceholder: { parts: [{ name: 'db', type: 'Identifier' }, 'events'] },
      expression: { offset: 2 },
      call: { offset: 7 },
    });
  });

  it('records each position grammar as its own parse', () => {
    const accounting = enableNodeAccounting();
    try {
      parseSortItemSyntax('position_grammar_sort');
      parseGroupingElementSyntax('position_grammar_group');
      parseNameSyntax('position_grammar_name');
      parseNameSyntax('position_grammar_name');
      expect(accounting.report().parses).toEqual([
        { position: 'name', parses: 2, repeats: 1 },
        { position: 'grouping_element', parses: 1, repeats: 0 },
        { position: 'sort_item', parses: 1, repeats: 0 },
      ]);
    } finally {
      disableNodeAccounting();
    }
  });
});
