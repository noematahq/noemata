import { describe, expect, test } from 'vitest';
import { scanSQL, substituteParameters } from '@noemata/sql/placeholders.ts';
import { clickhouseDialect } from './dialect.ts';

const scan = (sql: string) => clickhouseDialect.scanPlaceholders(sql);

describe('ClickHouseDialect.scanPlaceholders', () => {
  test('scans name, type, and source offsets', () => {
    const sql = 'SELECT * FROM t WHERE a = {svc:String} AND b < {n:UInt64}';
    expect(scan(sql)).toEqual([
      { name: 'svc', type: 'String', start: 26, end: 38 },
      { name: 'n', type: 'UInt64', start: 47, end: 57 },
    ]);
  });

  test('keeps a parameterized type verbatim', () => {
    expect(scan("SELECT {t:DateTime64(3, 'UTC')}")).toEqual([
      { name: 't', type: "DateTime64(3, 'UTC')", start: 7, end: 31 },
    ]);
  });

  test('ignores a placeholder inside a string literal', () => {
    expect(scan("SELECT '{x:String}'")).toEqual([]);
  });

  test('repeated scans of the same SQL are equal, and distinct SQL keeps distinct results', () => {
    const sql = 'SELECT {a:String} FROM t WHERE b = {c:Int32}';
    expect(scan(sql)).toEqual(scan(sql));
    expect(scan('SELECT {b:Int32}')).toEqual([{ name: 'b', type: 'Int32', start: 7, end: 16 }]);
  });
});

describe('substituteParameters over a ClickHouse scan', () => {
  test('splices the literals the formatter renders and names what it consumed', () => {
    const scanned = scanSQL(clickhouseDialect, 'SELECT {a:String}, {b:Int32}, {a:String}');
    const { sql, substituted } = substituteParameters(scanned, { a: 'x', b: 1 }, (value, type) =>
      type === 'String' ? `'${String(value)}'` : null,
    );
    expect(sql).toBe("SELECT 'x', {b:Int32}, 'x'");
    expect([...substituted]).toEqual(['a']);
  });
});
