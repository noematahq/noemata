import { describe, it, expect } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { extractSQLParams } from '@noemata/frames/shared/db/extract_sql_params.ts';

describe('extractSQLParams (ClickHouse)', () => {
  it('extracts a single parameter', () => {
    expect(
      extractSQLParams(clickhouseDialect, 'SELECT * FROM spans WHERE name = {svc:String}'),
    ).toEqual([{ name: 'svc', type: 'String' }]);
  });

  it('extracts multiple parameters', () => {
    const sql = 'SELECT * FROM spans WHERE name = {svc:String} AND duration > {min:UInt64}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'svc', type: 'String' },
      { name: 'min', type: 'UInt64' },
    ]);
  });

  it('deduplicates repeated parameters', () => {
    const sql = 'SELECT {x:Int32} + {x:Int32}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([{ name: 'x', type: 'Int32' }]);
  });

  it('treats different types of the same name as separate', () => {
    const sql = 'SELECT {x:Int32}, {x:String}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'x', type: 'Int32' },
      { name: 'x', type: 'String' },
    ]);
  });

  it('ignores parameters in string literals', () => {
    const sql = "SELECT * FROM spans WHERE name = '{notAParam:String}'";
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([]);
  });

  it('returns empty for SQL without parameters', () => {
    expect(extractSQLParams(clickhouseDialect, 'SELECT * FROM spans')).toEqual([]);
  });

  it('returns empty for invalid SQL', () => {
    expect(extractSQLParams(clickhouseDialect, 'NOT VALID SQL !!!')).toEqual([]);
  });

  it('handles parameters in different clauses', () => {
    const sql = `
      SELECT {col:String} AS value
      FROM spans
      WHERE service = {svc:String}
      LIMIT {n:UInt32}
    `;
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'col', type: 'String' },
      { name: 'svc', type: 'String' },
      { name: 'n', type: 'UInt32' },
    ]);
  });

  it('handles Float64 parameters', () => {
    const sql = 'SELECT * FROM spans WHERE duration > {threshold:Float64}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'threshold', type: 'Float64' },
    ]);
  });

  it('extracts DateTime keyword type parameters', () => {
    const sql = 'SELECT * FROM spans WHERE ts > {start:DateTime}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([{ name: 'start', type: 'DateTime' }]);
  });

  it('extracts Array(String) type parameters', () => {
    const sql = 'SELECT * FROM spans WHERE service IN {svcs:Array(String)}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'svcs', type: 'Array(String)' },
    ]);
  });

  it('extracts Map(String, String) type parameters', () => {
    const sql = 'SELECT * FROM spans WHERE attributes = {attrs:Map(String, String)}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'attrs', type: 'Map(String, String)' },
    ]);
  });

  it('extracts DateTime64 with precision and timezone', () => {
    const sql = "SELECT * FROM spans WHERE ts > {start:DateTime64(3, 'UTC')}";
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'start', type: "DateTime64(3, 'UTC')" },
    ]);
  });

  it('extracts nested complex types', () => {
    const sql = 'SELECT {data:Array(Tuple(String, Int32))}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'data', type: 'Array(Tuple(String, Int32))' },
    ]);
  });

  it('extracts parameters whose name spells a SQL keyword', () => {
    // The tokenizer classifies these names as their keyword token
    // (`BY`, `FROM`, `LIMIT`, `SELECT`), not a generic identifier — they
    // must still be recognised as parameters so context binding resolves
    // them (regression: `{by:String}` reached ClickHouse unbound).
    const sql = 'SELECT {by:String}, {from:String}, {limit:UInt32}, {select:Int32}';
    expect(extractSQLParams(clickhouseDialect, sql)).toEqual([
      { name: 'by', type: 'String' },
      { name: 'from', type: 'String' },
      { name: 'limit', type: 'UInt32' },
      { name: 'select', type: 'Int32' },
    ]);
  });

  it('does not treat a numeric or string name slot as a parameter', () => {
    // Only identifier-shaped name slots are parameters; `{1:...}` /
    // `{'k':...}` are not (guards the widened name check).
    expect(extractSQLParams(clickhouseDialect, "SELECT {1:Int32}, {'k':String}")).toEqual([]);
  });
});
