import { describe, expect, test } from 'vitest';
import type { Query, QueryObject } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { prependMissingGroupByDimensions } from '@noemata/sql/prepend_group_by_dimensions.ts';
import {
  structuredQueryToNode,
  type NodeStructuredQuery,
} from '@noemata/sql/structured_query_to_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { referencedTables } from '@noemata/sql/table_references.ts';
import type { QueryNode, QuerySelectNode } from '@noemata/sql/query_node.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/**
 * Mirror the engine path: the structural GROUP BY prepend, the pure
 * structured-query → node build, then a single ClickHouse render. This is
 * the node-based successor to the old `compileStructuredQuery`; nested
 * queries are expressed with `structuredQueryToNode(...)` rather than bare nested
 * `StructuredQuery` objects.
 */
function render(query: NodeStructuredQuery): QueryObject {
  const { sql, parameters } = clickhouseDialect.render(
    structuredQueryToNode(prependMissingGroupByDimensions(query)),
  );
  return parameters === undefined ? { sql } : { sql, parameters };
}

describe('structuredQueryToNode — clauses', () => {
  test('FROM only', () => {
    expect(render({ from: 'spans' })).toEqual({ sql: 'SELECT * FROM spans' });
  });

  test('explicit SELECT *', () => {
    expect(render({ from: 'spans', select: '*' }).sql).toBe('SELECT * FROM spans');
  });

  test('empty select array falls back to SELECT *', () => {
    expect(render({ from: 'spans', select: [] }).sql).toBe('SELECT * FROM spans');
  });

  test('aliased record select items are quoted', () => {
    expect(render({ from: 'spans', select: { as: { a: 'col1', b: 'col2', c: 'col3' } } }).sql).toBe(
      'SELECT col1 AS a, col2 AS b, col3 AS c FROM spans',
    );
  });

  test('one `as` names as many output columns as it holds, in key order', () => {
    // A clause needs one `as` per run of aliased columns, not one per column,
    // and the entries project in the order they are written — beside the bare
    // items around them.
    expect(
      render({
        from: 'spans',
        select: [
          'ServiceName',
          { as: { Requests: 'count()', Errors: 'countIf(IsError)' } },
          'Duration',
        ],
      }).sql,
    ).toBe(
      'SELECT ServiceName, count() AS Requests, countIf(IsError) AS Errors, Duration FROM spans',
    );
  });

  test('mixed select: bare string, record alias, and {sql} fragment', () => {
    const result = render({
      from: 'spans',
      select: [
        'ServiceName',
        { as: { total: 'count()' } },
        { sql: 'avg(Duration) AS avg_dur', parameters: { p: 1 } },
      ],
    });
    // The value `p` has no placeholder in the text, so the statement binds nothing.
    expect(result).toEqual({
      sql: 'SELECT ServiceName, count() AS total, avg(Duration) AS avg_dur FROM spans',
    });
  });

  test('aliased select item carries its expression parameters', () => {
    const result = render({
      from: 'spans',
      select: {
        as: {
          avg_duration: {
            sql: 'avg(Duration) FILTER (WHERE Duration > {min:UInt32})',
            parameters: { min: 100 },
          },
        },
      },
    });
    expect(result).toEqual({
      sql: 'SELECT avg(Duration) FILTER (WHERE Duration > {qp0:UInt32}) AS avg_duration FROM spans',
      parameters: { qp0: 100 },
    });
  });

  test('WHERE clause', () => {
    expect(render({ from: 'spans', where: "ServiceName = 'frontend'" }).sql).toBe(
      "SELECT * FROM spans WHERE ServiceName = 'frontend'",
    );
  });

  test('a node-based WHERE clause preserves its bound parameters', () => {
    expect(
      render({
        from: 'spans',
        where: q.uncached.binary(
          q.uncached.ident('Duration'),
          { greater_than: {} },
          q.uncached.param('minimum_duration', 500, 'uint64'),
        ),
      }),
    ).toEqual({
      sql: 'SELECT * FROM spans WHERE Duration > {qp0:UInt64}',
      parameters: { qp0: 500 },
    });
  });

  test('all clauses together (with group-by dimension prepend)', () => {
    expect(
      render({
        from: 'spans',
        select: { as: { avg_duration: 'avg(Duration)' } },
        where: "StatusCode = 'ERROR'",
        group_by: 'ServiceName',
        order_by: 'avg_duration DESC',
      }).sql,
    ).toBe(
      "SELECT ServiceName, avg(Duration) AS avg_duration FROM spans WHERE StatusCode = 'ERROR' GROUP BY ServiceName ORDER BY avg_duration DESC",
    );
  });
});

/**
 * Every value position reads text as SQL and `{ identifier }` as one
 * dialect-quoted name. Nothing is inferred from the text: `m.MetricName`
 * qualifies because it is SQL, and `{ identifier: 'http.status_code' }` is one
 * column because it is a name.
 */
describe('structuredQueryToNode — union levels', () => {
  test('renders a flat UNION ALL list, with each arm as a select', () => {
    expect(
      render({
        union_all: [
          structuredQueryToNode({ from: 'a', select: { as: { n: 'count()' } } }),
          'b',
          { table_function: { name: 'numbers', arguments: ['1'] } },
        ],
      }).sql,
    ).toBe(
      'SELECT count() AS n FROM a UNION ALL SELECT * FROM b UNION ALL SELECT * FROM numbers(1)',
    );
  });

  test('a nested union in an arm keeps its parentheses', () => {
    expect(
      render({
        union_all: ['a', structuredQueryToNode({ union_all: ['b', 'c'] })],
      }).sql,
    ).toBe('SELECT * FROM a UNION ALL (SELECT * FROM b UNION ALL SELECT * FROM c)');
  });

  test("an arm's own WITH stays inside a derived table, so later arms read the physical table", () => {
    expect(
      render({
        union_all: [
          structuredQueryToNode({ with: { spans: { cte: 'SELECT 1 AS n' } }, from: 'spans' }),
          'spans',
        ],
      }).sql,
    ).toBe(
      'SELECT * FROM (WITH spans AS (SELECT 1 AS n) SELECT * FROM spans) UNION ALL SELECT * FROM spans',
    );
  });

  test('trailing clauses wrap the chain, since ClickHouse applies them to one arm', () => {
    expect(
      render({
        with: { recent: { cte: structuredQueryToNode({ from: 'spans', where: 'x > 1' }) } },
        union_all: ['recent', 'spans'],
        order_by: { by: { n: 'DESC' } },
        limit: 10,
      }).sql,
    ).toBe(
      'WITH recent AS (SELECT * FROM spans WHERE x > 1) SELECT * FROM (SELECT * FROM recent UNION ALL SELECT * FROM spans) ORDER BY n DESC LIMIT 10',
    );
  });
});

describe('structuredQueryToNode — value expressions', () => {
  test('a qualified `group_by` dimension is SQL, and is auto-projected as SQL', () => {
    // Regression: the dimension was projected as a single quoted identifier
    // (`"m.MetricName"`), which no relation has.
    expect(
      render({
        from: 'metrics_sum',
        as: 'm',
        left_join: {
          from: 'metrics_gauge',
          as: 'g',
          on: 'm.ServiceInstanceId = g.ServiceInstanceId',
        },
        select: { as: { n: 'count()' } },
        group_by: 'm.MetricName',
      }).sql,
    ).toBe(
      'SELECT m.MetricName, count() AS n FROM metrics_sum AS m ' +
        'LEFT JOIN metrics_gauge AS g ON m.ServiceInstanceId = g.ServiceInstanceId ' +
        'GROUP BY m.MetricName',
    );
  });

  test('a dotted select item is a qualification, not one name', () => {
    expect(render({ from: 'spans', select: ['http.status_code'] }).sql).toBe(
      'SELECT http.status_code FROM spans',
    );
  });

  test('`{ identifier }` is one dialect-quoted name, whatever it contains', () => {
    expect(
      render({
        from: 'spans',
        select: [
          q.uncached.ident('http.status_code'),
          q.uncached.ident('weird "name'),
          q.uncached.ident('group by'),
        ],
      }).sql,
    ).toBe('SELECT `http.status_code`, `weird "name`, `group by` FROM spans');
  });

  test('`{ identifier }` reads the same in every value position', () => {
    expect(
      render({
        from: 'spans',
        select: { as: { n: 'count()' } },
        group_by: { identifier: 'http.status_code' },
        order_by: { identifier: 'http.status_code' },
      }).sql,
    ).toBe(
      'SELECT `http.status_code`, count() AS n FROM spans ' +
        'GROUP BY `http.status_code` ORDER BY `http.status_code`',
    );
  });

  test('`{ identifier }` partitions a window', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            running: ['sum(Duration)', { over: { partition_by: { identifier: 'http.route' } } }],
          },
        },
      }).sql,
    ).toBe('SELECT sum(Duration) OVER (PARTITION BY `http.route`) AS running FROM spans');
  });

  test('an `{ identifier }` dimension the select already projects is not prepended twice', () => {
    expect(
      render({
        from: 'spans',
        select: [{ identifier: 'http.status_code' }, { as: { n: 'count()' } }],
        group_by: { identifier: 'http.status_code' },
      }).sql,
    ).toBe('SELECT `http.status_code`, count() AS n FROM spans GROUP BY `http.status_code`');
  });

  test('`as` frees `identifier` and `sql` as output names', () => {
    // A bare object is the value expression; only `as` aliases, so both names
    // are reachable as aliases and neither is reserved.
    expect(render({ from: 'spans', select: { identifier: 'ServiceName' } }).sql).toBe(
      'SELECT ServiceName FROM spans',
    );
    expect(render({ from: 'spans', select: { as: { identifier: 'ServiceName' } } }).sql).toBe(
      'SELECT ServiceName AS identifier FROM spans',
    );
    expect(render({ from: 'spans', select: { as: { sql: 'ServiceName' } } }).sql).toBe(
      'SELECT ServiceName AS sql FROM spans',
    );
  });

  test('a select item that projects nothing throws rather than leaving a hole', () => {
    expect(() => render({ from: 'spans', select: [5 as never, 'ServiceName'] })).toThrow(
      /Invalid value expression/,
    );
    expect(() => render({ from: 'spans', select: [{ as: {} }, 'ServiceName'] })).toThrow(
      /Invalid select item/,
    );
  });

  test('a malformed value expression throws rather than splicing an empty span', () => {
    expect(() =>
      // Schema-rejected, but reachable from an unvalidated `@expr/*` resolution.
      render({
        from: 'spans',
        select: { as: { n: 'count()' } },
        group_by: { identifier: 'x', z: 1 } as never,
      }),
    ).toThrow(/Invalid value expression/);
  });
});

describe('structuredQueryToNode — ORDER BY', () => {
  test('raw string passes through', () => {
    expect(render({ from: 'spans', order_by: 'Duration DESC' }).sql).toBe(
      'SELECT * FROM spans ORDER BY Duration DESC',
    );
  });

  test('ALL shorthand', () => {
    expect(
      render({ from: 'spans', select: ['ServiceName', 'Duration'], order_by: { all: {} } }),
    ).toEqual({ sql: 'SELECT ServiceName, Duration FROM spans ORDER BY ALL' });
  });

  test('expression and direction tuple', () => {
    expect(
      render({
        from: 'spans',
        order_by: [
          { sql: 'Duration + {adjustment:Int64}', parameters: { adjustment: 5 } },
          { desc: {} },
        ],
      }),
    ).toEqual({
      sql: 'SELECT * FROM spans ORDER BY Duration + {qp0:Int64} DESC',
      parameters: { qp0: 5 },
    });
  });

  test('dict shorthand emits dialect-quoted identifiers (not Identifier params)', () => {
    expect(
      render({ from: 'spans', order_by: { by: { ServiceName: 'asc', Duration: 'DESC' } } }),
    ).toEqual({
      sql: 'SELECT * FROM spans ORDER BY ServiceName ASC, Duration DESC',
    });
  });

  test('`by` names any column, including one spelling a value-expression key', () => {
    // A sortable table builds `{ by: { <column>: <direction> } }` from the
    // header the user clicked, so a column named `sql` or `identifier` — or
    // `ASC`, unreachable while the map was bare — has to work here.
    expect(render({ from: 'spans', order_by: { by: { sql: 'DESC' } } }).sql).toBe(
      'SELECT * FROM spans ORDER BY sql DESC',
    );
    expect(render({ from: 'spans', order_by: { by: { identifier: 'asc' } } }).sql).toBe(
      'SELECT * FROM spans ORDER BY identifier ASC',
    );
    expect(render({ from: 'spans', order_by: { by: { ASC: 'DESC' } } }).sql).toBe(
      'SELECT * FROM spans ORDER BY ASC DESC',
    );
  });

  test('an expression form still applies when the value is not a direction', () => {
    expect(render({ from: 'spans', order_by: q.uncached.ident('http.status_code') }).sql).toBe(
      'SELECT * FROM spans ORDER BY `http.status_code`',
    );
    expect(render({ from: 'spans', order_by: { sql: 'Duration DESC' } }).sql).toBe(
      'SELECT * FROM spans ORDER BY Duration DESC',
    );
  });
});

describe('structuredQueryToNode — window functions', () => {
  test('partition + order', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            CumulativeErrors: [
              'sum(Errors)',
              { over: { partition_by: 'ServiceName', order_by: 'Bucket' } },
            ],
          },
        },
      }).sql,
    ).toBe(
      'SELECT sum(Errors) OVER (PARTITION BY ServiceName ORDER BY Bucket) AS CumulativeErrors FROM spans',
    );
  });

  test('order only — the cumulative default frame', () => {
    expect(
      render({
        from: 'spans',
        select: { as: { Running: ['sum(Count)', { over: { order_by: 'Bucket' } }] } },
      }).sql,
    ).toBe('SELECT sum(Count) OVER (ORDER BY Bucket) AS Running FROM spans');
  });

  test('partition only', () => {
    expect(
      render({
        from: 'spans',
        select: { as: { Total: ['sum(Count)', { over: { partition_by: 'ServiceName' } }] } },
      }).sql,
    ).toBe('SELECT sum(Count) OVER (PARTITION BY ServiceName) AS Total FROM spans');
  });

  test('multiple partition expressions', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            Running: [
              'sum(Count)',
              { over: { partition_by: ['ServiceName', 'HostName'], order_by: 'Bucket' } },
            ],
          },
        },
      }).sql,
    ).toBe(
      'SELECT sum(Count) OVER (PARTITION BY ServiceName, HostName ORDER BY Bucket) AS Running FROM spans',
    );
  });

  test('order_by dict form is dialect-quoted', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: { Running: ['sum(Count)', { over: { order_by: { by: { Bucket: 'asc' } } } }] },
        },
      }).sql,
    ).toBe('SELECT sum(Count) OVER (ORDER BY Bucket ASC) AS Running FROM spans');
  });

  test('carries the windowed expression parameters', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            Running: [
              { sql: 'countIf(Duration > {min:UInt32})', parameters: { min: 100 } },
              { over: { order_by: 'Bucket' } },
            ],
          },
        },
      }),
    ).toEqual({
      sql: 'SELECT countIf(Duration > {qp0:UInt32}) OVER (ORDER BY Bucket) AS Running FROM spans',
      parameters: { qp0: 100 },
    });
  });

  test('cumulative-over-buckets pattern alongside GROUP BY', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            Bucket: 'toStartOfHour(Timestamp)',
            Cumulative: ['sum(count())', { over: { order_by: 'Bucket' } }],
          },
        },
        group_by: 'Bucket',
      }).sql,
    ).toBe(
      'SELECT toStartOfHour(Timestamp) AS Bucket, sum(count()) OVER (ORDER BY Bucket) AS Cumulative FROM spans GROUP BY Bucket',
    );
  });
});

describe('structuredQueryToNode — LIMIT', () => {
  test('bare number', () => {
    expect(render({ from: 'spans', limit: 10 }).sql).toBe('SELECT * FROM spans LIMIT 10');
  });

  test('tuple [limit, offset]', () => {
    expect(render({ from: 'spans', limit: [10, 5] }).sql).toBe('SELECT * FROM spans LIMIT 5, 10');
  });

  test('object { limit, offset }', () => {
    expect(render({ from: 'spans', limit: { limit: 10, offset: 5 } }).sql).toBe(
      'SELECT * FROM spans LIMIT 5, 10',
    );
  });

  test('SQL fragment carries its parameters', () => {
    expect(
      render({
        from: 'spans',
        limit: { sql: '{row_count:UInt32}', parameters: { row_count: 25 } },
      }),
    ).toEqual({
      sql: 'SELECT * FROM spans LIMIT {qp0:UInt32}',
      parameters: { qp0: 25 },
    });
  });
});

describe('structuredQueryToNode — parameter merge across clauses', () => {
  test('the values that a placeholder names are collected', () => {
    expect(
      render({
        from: 'spans',
        where: { sql: 'Duration > {threshold:UInt32}', parameters: { threshold: 500 } },
        order_by: { sql: 'Timestamp', parameters: { limit: 100 } },
      }),
    ).toEqual({
      sql: 'SELECT * FROM spans WHERE Duration > {qp0:UInt32} ORDER BY Timestamp',
      parameters: { qp0: 500 },
    });
  });

  test('same name + same value in two clauses takes one position for each clause', () => {
    expect(
      render({
        from: 'spans',
        where: { sql: 'name = {svc:String}', parameters: { svc: 'frontend' } },
        order_by: { sql: '{svc:String}', parameters: { svc: 'frontend' } },
      }),
    ).toEqual({
      sql: 'SELECT * FROM spans WHERE name = {qp0:String} ORDER BY {qp1:String}',
      parameters: { qp0: 'frontend', qp1: 'frontend' },
    });
  });

  test('same name + different value binds each clause at its own position', () => {
    const result = render({
      from: 'spans',
      select: { sql: '{x:String}', parameters: { x: 'a' } },
      where: { sql: 'col > {x:UInt32}', parameters: { x: 'b' } },
      order_by: { sql: '{x:String}', parameters: { x: 'c' } },
    });
    expect(result.parameters).toEqual({ qp0: 'a', qp1: 'b', qp2: 'c' });
    expect(result.sql).toBe(
      'SELECT {qp0:String} FROM spans WHERE col > {qp1:UInt32} ORDER BY {qp2:String}',
    );
  });
});

describe('structuredQueryToNode — subquery FROM (nested select)', () => {
  test('wraps a nested structured query as a derived table and merges its parameters', () => {
    expect(
      render({
        from: structuredQueryToNode({
          from: 'spans',
          where: { sql: 'Duration > {min:UInt32}', parameters: { min: 500 } },
        }),
        select: { as: { total: 'count()' } },
      }),
    ).toEqual({
      sql: 'SELECT count() AS total FROM (SELECT * FROM spans WHERE Duration > {qp0:UInt32})',
      parameters: { qp0: 500 },
    });
  });

  test('binds parameters of one name in two nesting levels separately', () => {
    expect(
      render({
        from: structuredQueryToNode({
          from: 'spans',
          where: { sql: 'Duration > {x:UInt32}', parameters: { x: 500 } },
        }),
        where: { sql: 'ServiceName = {x:String}', parameters: { x: 'frontend' } },
      }),
    ).toEqual({
      sql: 'SELECT * FROM (SELECT * FROM spans WHERE Duration > {qp0:UInt32}) WHERE ServiceName = {qp1:String}',
      parameters: { qp0: 500, qp1: 'frontend' },
    });
  });

  test('a raw subquery fragment in FROM is left as-is (no auto-wrap)', () => {
    expect(render({ from: '(SELECT * FROM spans) sub', select: '*' }).sql).toBe(
      'SELECT * FROM (SELECT * FROM spans) sub',
    );
  });

  test('wraps a parsed statement as a derived table', () => {
    expect(render({ from: parsed('SELECT 1 AS value') as QuerySelectNode }).sql).toBe(
      'SELECT * FROM (SELECT 1 AS value)',
    );
  });
});

describe('structuredQueryToNode — FROM alias', () => {
  test('aliases a table relation', () => {
    expect(
      render({
        from: 'spans',
        as: 't',
        cross_join: { from: 'numbers' },
      }).sql,
    ).toBe('SELECT * FROM spans AS t CROSS JOIN numbers');
  });

  test('aliases a derived table', () => {
    expect(
      render({
        from: structuredQueryToNode({ from: 'spans' }),
        as: 's',
        cross_join: { from: 'numbers' },
      }).sql,
    ).toBe('SELECT * FROM (SELECT * FROM spans) AS s CROSS JOIN numbers');
  });

  test('aliases the `from` of a level without a join', () => {
    expect(render({ select: ['t.TraceId'], from: 'spans', as: 't' }).sql).toBe(
      'SELECT t.TraceId FROM spans AS t',
    );
  });
});

describe('structuredQueryToNode — JOIN', () => {
  test('inner_join with an ON predicate and aliases', () => {
    expect(
      render({
        from: 'spans',
        as: 's',
        inner_join: { from: 'services', as: 'svc', on: 's.ServiceName = svc.Name' },
      }).sql,
    ).toBe('SELECT * FROM spans AS s INNER JOIN services AS svc ON s.ServiceName = svc.Name');
  });

  test('left_join', () => {
    expect(
      render({
        from: 'spans',
        left_join: { from: 'services', on: 'spans.ServiceName = services.Name' },
      }).sql,
    ).toBe('SELECT * FROM spans LEFT JOIN services ON spans.ServiceName = services.Name');
  });

  test('right_join and full_join keywords', () => {
    expect(render({ from: 'a', right_join: { from: 'b', on: 'a.id = b.id' } }).sql).toBe(
      'SELECT * FROM a RIGHT JOIN b ON a.id = b.id',
    );
    expect(render({ from: 'a', full_join: { from: 'b', on: 'a.id = b.id' } }).sql).toBe(
      'SELECT * FROM a FULL JOIN b ON a.id = b.id',
    );
  });

  test('USING with a single column and a column list', () => {
    expect(render({ from: 'a', inner_join: { from: 'b', using: 'id' } }).sql).toBe(
      'SELECT * FROM a INNER JOIN b USING (id)',
    );
    expect(render({ from: 'a', inner_join: { from: 'b', using: ['id', 'region'] } }).sql).toBe(
      'SELECT * FROM a INNER JOIN b USING (id, region)',
    );
  });

  test('cross_join takes no condition', () => {
    expect(render({ from: 'a', cross_join: { from: 'b' } }).sql).toBe(
      'SELECT * FROM a CROSS JOIN b',
    );
  });

  test('a subquery join target is parenthesised and its parameters merge', () => {
    expect(
      render({
        from: 'spans',
        as: 's',
        left_join: {
          from: structuredQueryToNode({
            from: 'errors',
            where: { sql: 'Count > {min:UInt32}', parameters: { min: 5 } },
          }),
          as: 'e',
          on: 's.TraceId = e.TraceId',
        },
      }),
    ).toEqual({
      sql: 'SELECT * FROM spans AS s LEFT JOIN (SELECT * FROM errors WHERE Count > {qp0:UInt32}) AS e ON s.TraceId = e.TraceId',
      parameters: { qp0: 5 },
    });
  });

  test('an ON predicate carries its parameters', () => {
    expect(
      render({
        from: 'a',
        inner_join: {
          from: 'b',
          on: { sql: 'a.id = b.id AND b.k = {k:String}', parameters: { k: 'x' } },
        },
      }),
    ).toEqual({
      sql: 'SELECT * FROM a INNER JOIN b ON a.id = b.id AND b.k = {qp0:String}',
      parameters: { qp0: 'x' },
    });
  });

  test('specifying both `on` and `using` throws', () => {
    expect(() =>
      render({ from: 'a', inner_join: { from: 'b', on: 'a.id = b.id', using: 'id' } }),
    ).toThrow(/cannot specify both `on` and `using`/);
  });

  test('a non-cross join with no condition throws', () => {
    expect(() => render({ from: 'a', inner_join: { from: 'b' } })).toThrow(
      /INNER JOIN requires an `on` or `using`/,
    );
  });

  test('an empty `using: []` is treated as no condition (not `USING ()`)', () => {
    expect(() => render({ from: 'a', inner_join: { from: 'b', using: [] } })).toThrow(
      /INNER JOIN requires an `on` or `using`/,
    );
  });

  test('more than one join key throws', () => {
    // Deliberately invalid (the type/schema forbid two join keys) to exercise
    // the node-builder guard.
    const twoJoins = {
      from: 'a',
      inner_join: { from: 'b', on: 'a.id = b.id' },
      left_join: { from: 'c', on: 'a.id = c.id' },
    } as unknown as Parameters<typeof render>[0];
    expect(() => render(twoJoins)).toThrow(/at most one join key is allowed/);
  });

  test('a list of targets joins each in order onto the relation built so far', () => {
    expect(
      render({
        from: 'part_events',
        as: 'e',
        left_join: [
          { from: 'partition_parts', as: 'p', on: 'e.Host = p.Host' },
          { from: 'table_limits', as: 't', using: ['Database', 'Table'] },
        ],
      }).sql,
    ).toBe(
      'SELECT * FROM part_events AS e LEFT JOIN partition_parts AS p ON e.Host = p.Host ' +
        'LEFT JOIN table_limits AS t USING (Database, Table)',
    );
  });

  test('the analysis tables report both joined tables', () => {
    const node = structuredQueryToNode({
      from: 'spans',
      inner_join: { from: 'services', on: 'spans.ServiceName = services.Name' },
    });
    expect([...referencedTables(node, clickhouseDialect.context)].sort()).toEqual([
      'services',
      'spans',
    ]);
  });
});

describe('structuredQueryToNode — WITH clause', () => {
  test('a raw string CTE body', () => {
    expect(
      render({
        with: { recent: { cte: 'SELECT * FROM spans WHERE Duration > 100' } },
        from: 'recent',
      }).sql,
    ).toBe('WITH recent AS (SELECT * FROM spans WHERE Duration > 100) SELECT * FROM recent');
  });

  test('a fragment CTE body carries its parameters', () => {
    expect(
      render({
        with: {
          recent: {
            cte: {
              sql: 'SELECT * FROM spans WHERE Duration > {min:UInt32}',
              parameters: { min: 250 },
            },
          },
        },
        from: 'recent',
      }),
    ).toEqual({
      sql: 'WITH recent AS (SELECT * FROM spans WHERE Duration > {qp0:UInt32}) SELECT * FROM recent',
      parameters: { qp0: 250 },
    });
  });

  test('multiple CTEs in insertion order', () => {
    expect(
      render({
        with: {
          recent: { cte: structuredQueryToNode({ from: 'spans' }) },
          by_service: { cte: structuredQueryToNode({ from: 'recent', select: 'ServiceName' }) },
        },
        from: 'by_service',
      }).sql,
    ).toBe(
      'WITH recent AS (SELECT * FROM spans), by_service AS (SELECT ServiceName FROM recent) SELECT * FROM by_service',
    );
  });

  test('a CTE body may itself declare a WITH clause', () => {
    expect(
      render({
        with: {
          outer_cte: {
            cte: structuredQueryToNode({
              with: { inner_cte: { cte: structuredQueryToNode({ from: 'spans' }) } },
              from: 'inner_cte',
            }),
          },
        },
        from: 'outer_cte',
      }).sql,
    ).toBe(
      'WITH outer_cte AS (WITH inner_cte AS (SELECT * FROM spans) SELECT * FROM inner_cte) SELECT * FROM outer_cte',
    );
  });

  test('CTE names with embedded double quotes are escaped', () => {
    expect(
      render({
        with: { 'weird"name': { cte: structuredQueryToNode({ from: 'spans' }) } },
        from: 'spans',
      }).sql,
    ).toBe('WITH `weird"name` AS (SELECT * FROM spans) SELECT * FROM spans');
  });

  test('an empty with record emits no WITH prefix', () => {
    expect(render({ with: {}, from: 'spans' }).sql).toBe('SELECT * FROM spans');
  });

  test('a CSE entry renders as `WITH <expr> AS <name>`', () => {
    expect(render({ with: { peak: { cse: 'max(Duration)' } }, from: 'spans' }).sql).toBe(
      'WITH max(Duration) AS peak SELECT * FROM spans',
    );
  });
});

describe('structuredQueryToNode — table functions', () => {
  test('a `{ table_function }` from renders the call', () => {
    expect(
      render({
        from: {
          table_function: { name: 'merge', arguments: ["'system'", "'^query_log(_[0-9]+)?$'"] },
        },
        select: 'count()',
      }).sql,
    ).toBe("SELECT count() FROM merge('system', '^query_log(_[0-9]+)?$')");
  });

  test('a nested call and an identifier path render as arguments', () => {
    const node = structuredQueryToNode({
      from: {
        table_function: {
          name: 'clusterAllReplicas',
          arguments: [
            '_cluster_name',
            { table_function: { name: 'merge', arguments: ["'system'", "'^query_log$'"] } },
          ],
        },
      },
      as: 'q',
      inner_join: { from: 'system.tables', as: 't', on: 'q.tables[1] = t.name' },
    });
    expect(clickhouseDialect.render(node).sql).toBe(
      "SELECT * FROM clusterAllReplicas(_cluster_name, merge('system', '^query_log$')) AS q INNER JOIN system.tables AS t ON q.tables[1] = t.name",
    );
    expect([...referencedTables(node, clickhouseDialect.context)].sort()).toEqual(['tables']);
  });

  test('a nested call as text renders as an argument', () => {
    expect(
      render({
        from: {
          table_function: {
            name: 'clusterAllReplicas',
            arguments: ['_cluster_name', "merge('system', '^query_log(_[0-9]+)?$')"],
          },
        },
      }).sql,
    ).toBe(
      "SELECT * FROM clusterAllReplicas(_cluster_name, merge('system', '^query_log(_[0-9]+)?$'))",
    );
  });

  test('call text in `from` parses to a table function node in relation position', () => {
    const relation = q.uncached.syntax
      .relation('clusterAllReplicas(default, system.query_log)')
      .parseRelation(clickhouseDialect.context);
    expect(relation.kind).toBe('table_function');
    expect(render({ from: 'clusterAllReplicas(default, system.query_log)' }).sql).toBe(
      'SELECT * FROM clusterAllReplicas(default, system.query_log)',
    );
    // Relation text holds no alias: an aliased call stays text and renders as written.
    expect(
      q.uncached.syntax.relation('numbers(10) AS n').parseRelation(clickhouseDialect.context).kind,
    ).toBe('syntax');
  });

  test('selects from relation text with an alias when structure aliases it for a join', () => {
    expect(
      render({
        from: 'numbers(10) AS n',
        as: 'x',
        inner_join: { from: 'events FINAL', as: 'e', on: 'x.number = e.id' },
      }).sql,
    ).toBe(
      'SELECT * FROM (SELECT * FROM numbers(10) AS n) AS x INNER JOIN events AS e FINAL ON x.number = e.id',
    );
  });
});

describe('structuredQueryToNode — validation', () => {
  test('throws when `from` is missing', () => {
    expect(() => render({} as unknown as NodeStructuredQuery)).toThrow(/`from` is required/);
  });

  test('throws a clear error when `from` is a primitive', () => {
    expect(() => render({ from: 42 } as unknown as NodeStructuredQuery)).toThrow(
      /Invalid `from`: expected a QueryFragment or QueryTableNode, got number/,
    );
  });

  test('throws a clear error when `from` is an object that is neither a fragment nor a relation node', () => {
    expect(() =>
      render({
        from: { sql: 'x', from: 'spans' },
      } as unknown as NodeStructuredQuery),
    ).toThrow(/Invalid `from`: object is neither a QueryFragment nor a relation QueryTableNode/);
  });
});

describe('structuredQueryToNode — extract_sql_references against rendered SQL', () => {
  function tables(node: QueryNode): string[] {
    return [...referencedTables(node, clickhouseDialect.context)].sort();
  }

  test('a CTE name is not reported as an external table', () => {
    const node = structuredQueryToNode({
      with: { recent: { cte: structuredQueryToNode({ from: 'spans', where: 'Duration > 100' }) } },
      from: 'recent',
      select: { as: { total: 'count()' } },
    });
    expect(tables(node)).toEqual(['spans']);
  });

  test('a FROM-subquery still reports its external table', () => {
    const node = structuredQueryToNode({
      from: structuredQueryToNode({ from: 'spans', select: ['ServiceName', 'Duration'] }),
      select: { as: { total: 'count()' } },
    });
    expect(tables(node)).toEqual(['spans']);
  });
});

/**
 * A pre-built {@link QueryExpressionNode} in a value position. This is what a
 * block or expression composes when it builds SQL structurally instead of as
 * text: the node reaches the dialect untouched, so its parameters bind by type
 * and its names are quoted, with nothing parsed on the way.
 */
describe('structuredQueryToNode — query nodes in value positions', () => {
  test('a node is an aliased select value', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            Slow: q.uncached.binary(
              q.uncached.ident('Duration'),
              { greater_than: {} },
              q.uncached.param('cut', 500, 'int64'),
            ),
          },
        },
      }),
    ).toEqual({
      sql: 'SELECT Duration > {qp0:Int64} AS Slow FROM spans',
      parameters: { qp0: 500 },
    });
  });

  test('a node is an unaliased select item, a dimension, and a sort key', () => {
    const bucket = q.uncached.call('toStartOfHour', [q.uncached.ident('Timestamp')]);
    expect(
      render({
        from: 'spans',
        select: [bucket, { as: { n: 'count()' } }],
        group_by: bucket,
        order_by: [bucket, { desc: {} }],
      }).sql,
    ).toBe(
      'SELECT toStartOfHour(Timestamp), count() AS n FROM spans ' +
        'GROUP BY toStartOfHour(Timestamp) ORDER BY toStartOfHour(Timestamp) DESC',
    );
  });

  test('a node is a whole ORDER BY clause, sorted ascending', () => {
    expect(render({ from: 'spans', order_by: q.uncached.ident(['s', 'Duration']) }).sql).toBe(
      'SELECT * FROM spans ORDER BY s.Duration',
    );
  });

  test('a node binds a `with` scalar', () => {
    expect(
      render({
        with: { cutoff: { cse: q.uncached.param('cutoff', 500, 'int64') } },
        from: 'spans',
        where: 'Duration > cutoff',
      }),
    ).toEqual({
      sql: 'WITH {qp0:Int64} AS cutoff SELECT * FROM spans WHERE Duration > cutoff',
      parameters: { qp0: 500 },
    });
  });

  test('a node spells its own OVER, where the tuple form spells the window', () => {
    expect(
      render({
        from: 'spans',
        select: {
          as: {
            Running: q.uncached.over(
              q.uncached.aggregate('sum', { expressions: [q.uncached.ident('Errors')] }),
              q.uncached.windowSpecification({ partition_by: [q.uncached.ident('ServiceName')] }),
            ),
          },
        },
      }).sql,
    ).toBe('SELECT sum(Errors) OVER (PARTITION BY ServiceName) AS Running FROM spans');
  });

  test('a node dimension is never auto-projected — it has no text to be named by', () => {
    // The prepend names a column by the dimension's own text, which a node has
    // none of until the dialect prints it. Project it through `as` instead.
    const bucket = q.uncached.call('toStartOfHour', [q.uncached.ident('Timestamp')]);
    expect(render({ from: 'spans', select: { as: { n: 'count()' } }, group_by: bucket }).sql).toBe(
      'SELECT count() AS n FROM spans GROUP BY toStartOfHour(Timestamp)',
    );
  });

  test('a node and its authored twin lower alike where both can spell a value', () => {
    const authored = render({
      from: 'spans',
      select: q.uncached.ident('http.status_code'),
    });
    const node = render({ from: 'spans', select: q.uncached.ident('http.status_code') });
    expect(node).toEqual(authored);
  });
});

describe('structuredQueryToNode — grouping_sets', () => {
  test('a map-form grouping_sets renders as GROUP BY GROUPING SETS in author order', () => {
    expect(
      render({
        from: 'spans',
        select: ['ServiceName', 'count()'],
        group_by: {
          grouping_sets: {
            by_service: ['ServiceName'],
            total: [],
          },
        },
      }).sql,
    ).toBe('SELECT ServiceName, count() FROM spans GROUP BY GROUPING SETS ((ServiceName), ())');
  });

  test('a positional grouping_sets renders sets in author order', () => {
    expect(
      render({
        from: 'spans',
        select: ['count()'],
        group_by: {
          grouping_sets: [['ServiceName', 'HostName'], ['ServiceName'], []],
        },
      }).sql,
    ).toBe(
      'SELECT ServiceName, HostName, count() FROM spans ' +
        'GROUP BY GROUPING SETS ((ServiceName, HostName), (ServiceName), ())',
    );
  });

  test('the union of set dimensions is prepended, so every set names its columns', () => {
    // `by_service` names `ServiceName`, `by_host` names `HostName`; the prepend
    // projects both so a row from either set carries its dimension by name (the
    // sibling column reads NULL, per SQL grouping-sets semantics).
    expect(
      render({
        from: 'spans',
        select: [{ as: { n: 'count()' } }],
        group_by: {
          grouping_sets: {
            by_service: ['ServiceName'],
            by_host: ['HostName'],
          },
        },
      }).sql,
    ).toBe(
      'SELECT ServiceName, HostName, count() AS n FROM spans ' +
        'GROUP BY GROUPING SETS ((ServiceName), (HostName))',
    );
  });

  test('the { grouping: {} } placeholder on the map form renders as a CASE over the bitmask of the union', () => {
    expect(
      render({
        from: 'spans',
        select: [{ as: { grouping: { grouping: {} }, n: 'count()' } }],
        group_by: {
          grouping_sets: {
            by_service: ['ServiceName'],
            total: [],
          },
        },
      }).sql,
    ).toBe(
      "SELECT ServiceName, CASE GROUPING(ServiceName) WHEN 0 THEN 'by_service' WHEN 1 THEN 'total' END AS grouping, count() AS n " +
        'FROM spans GROUP BY GROUPING SETS ((ServiceName), ())',
    );
  });

  test('the placeholder on the positional form yields the set index as a string', () => {
    expect(
      render({
        from: 'spans',
        select: [{ as: { g: { grouping: {} }, n: 'count()' } }],
        group_by: { grouping_sets: [['ServiceName'], []] },
      }).sql,
    ).toBe(
      "SELECT ServiceName, CASE GROUPING(ServiceName) WHEN 0 THEN '0' WHEN 1 THEN '1' END AS g, count() AS n " +
        'FROM spans GROUP BY GROUPING SETS ((ServiceName), ())',
    );
  });

  test('the bitmask reads left to right — GROUPING(a, b) is (a-aggregated << 1) | b-aggregated', () => {
    // With two dimensions in the union, the first argument occupies the higher
    // bit: `by_a` (has a, missing b) is `01` = 1; `by_b` (missing a, has b) is
    // `10` = 2; `total` (missing both) is `11` = 3.
    expect(
      render({
        from: 'spans',
        select: [{ as: { g: { grouping: {} } } }, 'count()'],
        group_by: {
          grouping_sets: {
            by_a: ['A'],
            by_b: ['B'],
            total: [],
          },
        },
      }).sql,
    ).toBe(
      "SELECT A, B, CASE GROUPING(A, B) WHEN 1 THEN 'by_a' WHEN 2 THEN 'by_b' WHEN 3 THEN 'total' END AS g, count() FROM spans " +
        'GROUP BY GROUPING SETS ((A), (B), ())',
    );
  });
});
