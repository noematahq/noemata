import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

/** Rows with a NULL in every nullable column, a zero, and an empty string. */
const ROWS =
  "values('a Nullable(Int64), b Nullable(Int64), s Nullable(String), c Nullable(UInt8)', " +
  "(1, 2, 'x', 1), (NULL, 3, NULL, 0), (4, NULL, 'y', NULL), (NULL, NULL, NULL, NULL), " +
  "(0, 0, '', 1), (-5, 5, 'it''s', 0))";

/** ClickHouse spellings the parser pairs with an IR shape in a `native` node. */
const ROW_SPELLINGS = [
  'if(c, a, b)',
  "if(a > b, s, 'z')",
  'multiIf(c, a, b > 1, b, 0)',
  'ifNull(a, b)',
  "ifNull(s, 'n')",
  'coalesce(a, b, 0)',
  'plus(a, b)',
  'minus(a, b)',
  'multiply(a, b)',
  'divide(a, b)',
  "concat(s, '-')",
  'equals(a, b)',
  'notEquals(a, b)',
  'less(a, b)',
  'lessOrEquals(a, b)',
  'greater(a, b)',
  'greaterOrEquals(a, b)',
  'and(c, a > 0)',
  'or(c, a > 0)',
  'isDistinctFrom(a, b)',
  'isNotDistinctFrom(a, b)',
  'a % 3',
  "concat(s, 'it\\'s')",
];

const AGGREGATE_SPELLINGS = [
  'sum(a) FILTER (WHERE c)',
  'count(DISTINCT b)',
  'count(*)',
  'count(*) FILTER (WHERE a > 0)',
];

/** The IR shape of `sql` rendered without its ClickHouse spelling. */
function shape(sql: string): string {
  const node = clickhouseDialect.parseExpressionOrThrow(q.uncached, sql);
  if (!(node.kind === 'native')) {
    throw new Error(`${sql} parses without a native spelling`);
  }
  return clickhouseDialect.render(node.body.node).sql;
}

describe('a native spelling evaluates the same as its IR shape', () => {
  let client: ClickHouseClientLike;
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    await client.close();
  });

  const rowsOf = async (sql: string) =>
    (await client.query({ query: sql, format: 'JSONEachRow' })).json<Record<string, unknown>>();

  const compare = async (spelled: string, from: string) => {
    const shaped = shape(spelled);
    const rows = await rowsOf(
      `SELECT ${spelled} AS spelled, ${shaped} AS shaped, ` +
        `toTypeName(spelled) AS spelled_type, toTypeName(shaped) AS shaped_type FROM ${from}`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.map(({ spelled, spelled_type }) => ({ value: spelled, type: spelled_type })),
    ).toEqual(rows.map(({ shaped, shaped_type }) => ({ value: shaped, type: shaped_type })));
  };

  it.each(ROW_SPELLINGS)('%s', async (spelled) => {
    await compare(spelled, ROWS);
  });

  it.each(AGGREGATE_SPELLINGS)('%s', async (spelled) => {
    await compare(spelled, ROWS);
  });
});
