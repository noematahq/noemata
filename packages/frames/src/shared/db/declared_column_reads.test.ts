import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { undeclaredColumnReads } from './declared_column_reads.ts';

const DECLARED = new Map([
  ['Timestamp', 'DateTime64(9)'],
  ['Body', 'String'],
  ['Attributes', 'Map(String, String)'],
]);

/** The undeclared columns `sql` reads, where `Size` is a scalar of the table. */
function reads(sql: string): string[] | undefined {
  return undeclaredColumnReads(
    clickhouseDialect.parseExpressionOrRaw(q.uncached, sql),
    DECLARED,
    (name) => name === 'Size',
    clickhouseDialect.context,
  );
}

describe('undeclaredColumnReads', () => {
  it('lists the names an expression reads that are no declared column, scalar, or level scalar', () => {
    expect({
      declared: reads("Body != '' AND Attributes['k'] = 'v'"),
      scalar: reads('Size > 10'),
      levelScalar: reads('Timestamp >= _time_start'),
      lambda: reads("arrayExists(key -> key = 'k', mapKeys(Attributes))"),
      undeclared: reads("TraceId != '' AND lower(SeverityText) = 'error' AND TraceId != 'x'"),
    }).toEqual({
      declared: [],
      scalar: [],
      levelScalar: [],
      lambda: [],
      undeclared: ['TraceId', 'SeverityText'],
    });
  });

  it('returns `undefined` for an expression whose names cannot be listed', () => {
    expect({
      qualified: reads('logs.TraceId'),
      subquery: reads('Body IN (SELECT Body FROM other)'),
      unreadable: reads('Body ='),
    }).toEqual({ qualified: undefined, subquery: undefined, unreadable: undefined });
  });
});
