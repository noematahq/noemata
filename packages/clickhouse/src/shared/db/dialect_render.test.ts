import { describe, expect, test } from 'vitest';
import { queryInterval } from '@noemata/sql/query_interval.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { getBucketSize, intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

describe('clickhouseDialect.render — leaf nodes', () => {
  test('renders a literal, quoting a string from its value', () => {
    expect(clickhouseDialect.render(q.uncached.number('1.10')).sql).toBe('1.10');
    expect(clickhouseDialect.render(q.uncached.string("it's a \\ path")).sql).toBe(
      "'it\\'s a \\\\ path'",
    );
    expect(clickhouseDialect.render(q.uncached.bool(true)).sql).toBe('true');
    expect(clickhouseDialect.render(q.uncached.null()).sql).toBe('NULL');
  });

  test('param node emits a dialect placeholder named by its position and binds the value', () => {
    expect(clickhouseDialect.render(q.uncached.param('min', 500, 'uint32'))).toEqual({
      sql: '{qp0:UInt32}',
      parameters: { qp0: 500 },
    });
  });

  test('anonymous params use the qp prefix', () => {
    expect(clickhouseDialect.render(q.uncached.param(undefined, 'a', 'string'))).toEqual({
      sql: '{qp0:String}',
      parameters: { qp0: 'a' },
    });
  });

  test('an empty name is no preference, not a parameter called ""', () => {
    expect(clickhouseDialect.render(q.uncached.param('', 'a', 'string'))).toEqual({
      sql: '{qp0:String}',
      parameters: { qp0: 'a' },
    });
  });

  // A column need not be identifier-shaped, and `{Events.Timestamp:String}` is a
  // parse error ("Expected colon between name and type"). The placeholder takes
  // the name of its position, so the name of the node does not reach the SQL.
  test('a name that is not identifier-shaped does not reach the SQL', () => {
    expect(clickhouseDialect.render(q.uncached.param('Events.Timestamp', 1, 'int64'))).toEqual({
      sql: '{qp0:Int64}',
      parameters: { qp0: 1 },
    });
  });

  test('two parameters bind separately', () => {
    expect(
      clickhouseDialect.render(
        q.uncached.binary(
          q.uncached.param('a.b', 1, 'int64'),
          { add: {} },
          q.uncached.param('a-b', 2, 'int64'),
        ),
      ),
    ).toEqual({
      sql: '{qp0:Int64} + {qp1:Int64}',
      parameters: { qp0: 1, qp1: 2 },
    });
  });

  test('identifier nodes are quoted only when they need it, arrays become qualified paths', () => {
    expect(clickhouseDialect.render(q.uncached.ident('Service Name'))).toEqual({
      sql: '`Service Name`',
    });
    expect(clickhouseDialect.render(q.uncached.ident('from'))).toEqual({ sql: '`from`' });
    expect(clickhouseDialect.render(q.uncached.ident(['db', 'tbl']))).toEqual({ sql: 'db.tbl' });
  });

  test('a syntax leaf binds its parameters by position', () => {
    expect(
      clickhouseDialect.render(
        q.uncached.syntax.expression({ sql: 'x = {p:String}', parameters: { p: 'a' } }),
      ),
    ).toEqual({
      sql: 'x = {qp0:String}',
      parameters: { qp0: 'a' },
    });
  });

  test('query nodes pass through', () => {
    expect(clickhouseDialect.render(parsed('SELECT 1'))).toEqual({
      sql: 'SELECT 1',
      placeholders: [],
    });
  });
});

describe('clickhouseDialect.render — parameter binding across nodes', () => {
  test('a param node and a syntax leaf parameter of the same name bind separately', () => {
    const node = q.uncached.binary(
      q.uncached.syntax.expression({ sql: 'a = {p:String}', parameters: { p: 'x' } }),
      { or: {} },
      q.uncached.binary(q.uncached.ident('b'), { equal: {} }, q.uncached.param('p', 'y', 'string')),
    );
    const result = clickhouseDialect.render(node);
    expect(result.parameters).toEqual({ qp0: 'x', qp1: 'y' });
    expect(result.sql).toBe('a = {qp0:String} OR b = {qp1:String}');
  });

  test('same name + same value takes one position for each node', () => {
    const node = q.uncached.binary(
      q.uncached.param('p', 'x', 'string'),
      { equal: {} },
      q.uncached.param('p', 'x', 'string'),
    );
    expect(clickhouseDialect.render(node)).toEqual({
      sql: '{qp0:String} = {qp1:String}',
      parameters: { qp0: 'x', qp1: 'x' },
    });
  });

  test('a syntax leaf parameter replaces only real placeholders, not string literals', () => {
    // A {p:…} sequence inside a string literal is text of the literal and keeps its name.
    const node = q.uncached.binary(
      q.uncached.param('p', 'first', 'string'),
      { and: {} },
      q.uncached.syntax.expression({
        sql: "msg = '{p:x}' AND val = {p:String}",
        parameters: { p: 'second' },
      }),
    );
    const result = clickhouseDialect.render(node);
    expect(result.parameters).toEqual({ qp0: 'first', qp1: 'second' });
    expect(result.sql).toBe("{qp0:String} AND (msg = '{p:x}' AND val = {qp1:String})");
  });
});

describe('clickhouseDialect.render — structured queries', () => {
  test('renders a lowered structured query', () => {
    const node = structuredQueryToNode({
      from: 'spans',
      select: { as: { total: 'count()' } },
      where: 'Duration > 0',
    });
    expect(clickhouseDialect.render(node)).toEqual({
      sql: 'SELECT count() AS total FROM spans WHERE Duration > 0',
      placeholders: [],
    });
  });

  test('an identifier QueryNode in from is spliced verbatim', () => {
    const node = structuredQueryToNode({ from: q.uncached.ident('spans'), select: '*' });
    expect(clickhouseDialect.render(node)).toEqual({
      sql: 'SELECT * FROM spans',
      placeholders: [],
    });
  });

  test('a select node in from is a derived table', () => {
    const node = structuredQueryToNode({
      from: structuredQueryToNode({ from: 'spans', where: 'Duration > 0' }),
      select: { as: { total: 'count()' } },
    });
    expect(clickhouseDialect.render(node)).toEqual({
      sql: 'SELECT count() AS total FROM (SELECT * FROM spans WHERE Duration > 0)',
      placeholders: [],
    });
  });

  test('a select node CTE body is rendered into the with clause', () => {
    const node = structuredQueryToNode({
      with: { recent: { cte: structuredQueryToNode({ from: 'spans', where: 'Duration > 0' }) } },
      from: 'recent',
      select: '*',
    });
    expect(clickhouseDialect.render(node)).toEqual({
      sql: 'WITH recent AS (SELECT * FROM spans WHERE Duration > 0) SELECT * FROM recent',
      placeholders: [],
    });
  });
});

describe('clickhouseDialect.render — macros', () => {
  test('time_bucket buckets with the natural unit and normalizes to DateTime64', () => {
    // 1h / high → 1min buckets; emitted as INTERVAL 1 MINUTE (not milliseconds).
    const interval = getBucketSize(0, 3_600_000, 'high');
    expect(interval).toEqual({ value: 1, unit: 'minutes' });
    const node = q.uncached.timeBucket(
      q.uncached.ident('Timestamp'),
      queryInterval(interval),
      q.uncached.string('UTC'),
    );
    expect(clickhouseDialect.render(node)).toEqual({
      sql: `toDateTime64(toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC'), 3, 'UTC')`,
    });
  });

  test('time_bucket uses calendar units for month-scale ranges (regression)', () => {
    const twoYears = 2 * 365 * 24 * 3_600_000;
    // Must align to calendar months, not fixed 30-day windows from the epoch.
    expect(getBucketSize(0, twoYears, 'low')).toEqual({ value: 3, unit: 'months' });
    const interval = getBucketSize(0, twoYears, 'low');
    const node = q.uncached.timeBucket(
      q.uncached.ident('ts'),
      queryInterval(interval),
      q.uncached.string('UTC'),
    );
    expect(clickhouseDialect.render(node)).toEqual({
      sql: `toDateTime64(toStartOfInterval(ts, INTERVAL 3 MONTH, 'UTC'), 3, 'UTC')`,
    });
  });

  test('time_bucket renders explicit inputs', () => {
    const node = q.uncached.timeBucket(
      q.uncached.ident('Timestamp'),
      q.uncached.interval(7, 'minute'),
      q.uncached.string('UTC'),
    );
    expect(clickhouseDialect.render(node)).toEqual({
      sql: "toDateTime64(toStartOfInterval(Timestamp, INTERVAL 7 MINUTE, 'UTC'), 3, 'UTC')",
    });
  });

  test('timerange emits a predicate over its start and end', () => {
    const node = q.uncached.timerange(
      q.uncached.ident('Timestamp'),
      q.uncached.param('start', 0, 'int64'),
      q.uncached.param('end', 3_600_000, 'int64'),
    );
    expect(clickhouseDialect.render(node)).toEqual({
      sql: 'Timestamp >= fromUnixTimestamp64Milli({qp0:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp1:Int64})',
      parameters: { qp0: 0, qp1: 3_600_000 },
    });
  });

  test('timestamp normalizes a source expression to its time zone', () => {
    const node = q.uncached.timestamp(q.uncached.ident('Timestamp'), q.uncached.string('UTC'));
    expect(clickhouseDialect.render(node)).toEqual({ sql: `toDateTime64(Timestamp, 3, 'UTC')` });
  });

  test('time_interval emits its interval operand', () => {
    const node = q.uncached.timeInterval(
      q.uncached.number(intervalToMs({ value: 7, unit: 'minutes' })),
    );
    expect(clickhouseDialect.render(node)).toEqual({ sql: '420000' });
  });

  test('a level context does not change how a macro expands', () => {
    const node = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.timeInterval(q.uncached.number(60_000)))],
      from: q.uncached.ident('t'),
      context: { timerange: { start: 0, end: 1000 }, resolution: 'low' },
    });
    expect(clickhouseDialect.render(node)).toEqual({
      sql: 'SELECT 60000 FROM t',
      placeholders: [],
    });
  });
});
