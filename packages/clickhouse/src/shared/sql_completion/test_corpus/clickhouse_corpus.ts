/**
 * Curated slice of real ClickHouse SQL test queries.
 *
 * Sampled from {@link https://github.com/ClickHouse/ClickHouse/tree/master/tests/queries/0_stateless}.
 * The aim is breadth, not depth: window functions, FULL/ANY joins, USING,
 * arrayJoin, system table-functions, SET statements, DROP/CREATE DDL,
 * subqueries in `roundDown(x, (SELECT ...))`, decimal types, etc.
 *
 * Used by `complete_corpus.test.ts` as fuzz seeds — for every prefix of
 * every query and every cursor position, `classify()` must satisfy its
 * invariants. New queries can be added freely; they're treated as opaque
 * input.
 */
export const CLICKHOUSE_TEST_QUERIES: readonly string[] = [
  // Window functions (01591_window_functions)
  'SET enable_analyzer = 1',
  'select number, count() over (partition by intDiv(number, 3) order by number rows unbounded preceding) from numbers(10)',
  'select number, max(number) over (partition by intDiv(number, 3) order by number desc rows unbounded preceding) from numbers(10) settings max_block_size = 2',
  'select number, abs(number) over (partition by toString(intDiv(number, 3)) rows unbounded preceding) from numbers(10)',
  'select number, avg(number) over (order by number rows unbounded preceding) from numbers(10)',
  'select number, quantileExact(number) over (partition by intDiv(number, 3) AS value order by number rows unbounded preceding) q from numbers(10)',
  'select * from (select count(*) over (rows unbounded preceding) c from numbers(3)) where c > 0',
  'select * from (select * from numbers(5) order by rand()) order by count() over (order by number desc rows unbounded preceding) desc',
  'select sum(any(number + 1)) over (rows unbounded preceding) from numbers(1)',
  'select median(x) over (partition by x) from (select 1 x)',
  'select groupArray(number) over (rows unbounded preceding) from numbers(3)',
  'select groupArray(number) over () from numbers(3)',

  // Joins / USING (00203_full_join)
  'SET any_join_distinct_right_table_keys = 1',
  "SELECT k, x, y FROM (SELECT arrayJoin([1, 2, 3]) AS k, 'Hello' AS x) ANY FULL JOIN (SELECT range(k) AS y, arrayJoin([3, 4, 5]) AS k) USING k WHERE k < 10 ORDER BY k",
  "SELECT k, x, y FROM (SELECT arrayJoin([1, 2, 3]) AS k, 'Hello' AS x) ANY RIGHT JOIN (SELECT range(k) AS y, arrayJoin([3, 4, 5]) AS k) USING k WHERE k < 10 ORDER BY k",
  'DROP TABLE IF EXISTS t1_00203',
  'CREATE TABLE t1_00203 (k1 UInt32, k2 UInt32, k3 UInt32, val_t1 String) ENGINE=TinyLog',

  // Round / scalar subqueries (00805_round_down)
  'SELECT number as x, roundDown(x, [0, 1, 2, 3, 4, 5]) FROM system.numbers LIMIT 10',
  'SELECT toUInt8(number) as x, roundDown(x, [-1.5, e(), pi(), 5.5]) FROM system.numbers LIMIT 10',
  "SET send_logs_level = 'fatal'",
  'SELECT 1 as x, roundDown(x, [])',
  'SELECT 1 as x, roundDown(x, emptyArrayUInt8())',
  'SELECT number % 10 as x, roundDown(x, (SELECT groupArray(number * 1.25) FROM numbers(100000))) FROM system.numbers LIMIT 10',
  'SELECT toDecimal64(number, 5) / 100 as x, roundDown(x, [toDecimal64(0.04, 5), toDecimal64(0.05, 5), toDecimal64(0.06, 5)]) FROM system.numbers LIMIT 10',

  // Additional broad-coverage patterns
  'SELECT now(), today(), version()',
  'SELECT 1 + 2 * 3 - 4 / 5 % 6',
  "SELECT CASE WHEN x > 0 THEN 'pos' WHEN x < 0 THEN 'neg' ELSE 'zero' END FROM (SELECT -1 x UNION ALL SELECT 0 UNION ALL SELECT 1)",
  "SELECT toString(toDate('2023-01-01')), toDateTime64('2023-01-01', 3)",
  'WITH x AS (SELECT 1) SELECT * FROM x',
  'WITH x AS (SELECT 1), y AS (SELECT 2 FROM x) SELECT * FROM y',
  'SELECT arrayMap(x -> x * 2, [1,2,3])',
  'SELECT arrayFilter(x -> x > 1, [1,2,3])',
  "SELECT JSONExtract('{\"a\":1}', 'a', 'UInt32')",
  "SELECT * FROM remote('host:port', db, table)",
  "SELECT * FROM cluster('cluster_name', db.table)",
  'EXPLAIN SELECT 1',
  'EXPLAIN AST SELECT 1',
  'EXPLAIN PLAN SELECT 1',
  'EXPLAIN SYNTAX SELECT 1',
  'SHOW TABLES',
  'SHOW DATABASES',
  'SHOW CREATE TABLE foo',
  'DESCRIBE TABLE foo',
];
