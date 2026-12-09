import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { print } from '@noemata/clickhouse-sql/print.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { authored, call, expressionNode, ident, sql, tuple } from './rollup_sql.ts';

describe('rollup syntax trees', () => {
  it('writes each expression part of a template in the place of its slot', () => {
    expect([
      print(sql`toFloat64(${authored(testInterning.cached, 'Value')})`),
      print(sql`plus(${ident('a')}, ${ident('b')})`),
    ]).toEqual(['toFloat64(Value)', 'plus(a, b)']);
  });

  it('builds calls with parameters and tuples of their parts', () => {
    const value = authored(testInterning.cached, 'Value');
    expect([
      print(call('quantileDDState', [value], [authored(testInterning.cached, '0.01')])),
      print(tuple([value, value])),
    ]).toEqual(['quantileDDState(0.01)(Value)', '(Value, Value)']);
  });

  it('converts a tree to a node that renders the tree', () => {
    const time = sql`toDateTime64(${authored(testInterning.cached, 'TimeUnix')}, 9, 'UTC')`;
    expect(
      clickhouseDialect.render(expressionNode(testInterning.cached, call('minSimpleState', [time])))
        .sql,
    ).toBe("minSimpleState(toDateTime64(TimeUnix, 9, 'UTC'))");
  });
});
