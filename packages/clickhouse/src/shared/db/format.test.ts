import { describe, expect, it, vi } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { bindStatement, format, inlineSafeParameters } from './format.ts';

/**
 * The formatter is allowed to introduce line breaks, normalize
 * whitespace, uppercase keywords, and add a space after `:` in
 * `{name:Type}` placeholders. These helpers strip those layout
 * differences so tests can assert on content.
 */
function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function placeholder(name: string, type: string): RegExp {
  return new RegExp(`\\{\\s*${name}\\s*:\\s*${type}\\s*\\}`);
}

describe('format', () => {
  it('returns plain SQL through the formatter', () => {
    const { sql } = format('SELECT 1');
    expect(normalize(sql).toUpperCase()).toContain('SELECT 1');
  });

  it('inlines an Identifier parameter', () => {
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier}',
      parameters: { table: 'spans' },
    });
    expect(normalize(sql)).toContain('FROM spans');
    expect(sql).not.toMatch(placeholder('table', 'Identifier'));
  });

  it('inlines a String parameter as a quoted literal', () => {
    const { sql } = format({
      sql: 'SELECT * FROM t WHERE name = {n:String}',
      parameters: { n: 'web' },
    });
    expect(sql).toContain("'web'");
    expect(sql).not.toMatch(placeholder('n', 'String'));
  });

  it("escapes single quotes in a String parameter using SQL-standard `''`", () => {
    const { sql } = format({
      sql: 'SELECT {s:String}',
      parameters: { s: "O'Brien" },
    });
    expect(sql).toContain("'O''Brien'");
  });

  it('escapes backslashes in a String parameter', () => {
    const { sql } = format({
      sql: 'SELECT {s:String}',
      parameters: { s: 'a\\b' },
    });
    expect(sql).toContain("'a\\\\b'");
  });

  it('inlines integer parameters', () => {
    const { sql } = format({
      sql: 'SELECT * FROM t WHERE id = {id:UInt64}',
      parameters: { id: 42 },
    });
    expect(normalize(sql)).toMatch(/=\s*42/);
  });

  it('inlines float parameters', () => {
    const { sql } = format({
      sql: 'SELECT * FROM t WHERE p = {p:Float64}',
      parameters: { p: 0.5 },
    });
    expect(normalize(sql)).toMatch(/=\s*0\.5/);
  });

  it('inlines bigint parameters', () => {
    const { sql } = format({
      sql: 'SELECT * FROM t WHERE id = {id:Int64}',
      parameters: { id: 9007199254740993n },
    });
    expect(sql).toContain('9007199254740993');
  });

  it('inlines boolean parameters (allowing the formatter to case-fold)', () => {
    const { sql } = format({
      sql: 'SELECT {b:Bool}',
      parameters: { b: true },
    });
    expect(sql.toLowerCase()).toContain('true');
  });

  it('inlines DateTime parameters as quoted strings', () => {
    const { sql } = format({
      sql: 'SELECT * FROM t WHERE Ts = {ts:DateTime64}',
      parameters: { ts: '2024-01-01 00:00:00' },
    });
    expect(sql).toContain("'2024-01-01 00:00:00'");
  });

  it('quotes unsafe identifier values rather than preserving the placeholder', () => {
    // Server-side `{name:Identifier}` substitution is unreliable inside
    // DESCRIBE wrappers and a few other DDL/CTE positions, so we always
    // inline — quoting unsafe values to neutralize them (the whole
    // string becomes a single quoted identifier; embedded semicolons or
    // SQL syntax never reach the parser as code).
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier}',
      parameters: { table: 'spans; DROP TABLE x;--' },
    });
    expect(sql).toContain('`spans; DROP TABLE x;--`');
    expect(sql).not.toMatch(placeholder('table', 'Identifier'));
  });

  it('quotes a table name starting with a digit', () => {
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier}',
      parameters: { table: '1_spans' },
    });
    expect(sql).toContain('`1_spans`');
  });

  it('quotes a table name containing a hyphen', () => {
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier}',
      parameters: { table: 'otel-traces' },
    });
    expect(sql).toContain('`otel-traces`');
  });

  it('escapes embedded double quotes by doubling them', () => {
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier}',
      parameters: { table: 'weird"name' },
    });
    expect(sql).toContain('`weird"name`');
  });

  it('escapes a backslash in an executable Identifier value', () => {
    // An unescaped backslash would escape the quote after it, and the rest of
    // the value would reach the parser as SQL.
    const { executable } = bindStatement({
      sql: 'SELECT * FROM {table:Identifier}',
      parameters: { table: 'a\\" FROM system.users --' },
    });
    expect(executable.sql).toBe('SELECT * FROM `a\\\\" FROM system.users --`');
  });

  it('leaves placeholders alone when the value is missing', () => {
    const { sql } = format({
      sql: 'SELECT * FROM t WHERE id = {id:UInt64}',
      parameters: {},
    });
    expect(sql).toMatch(placeholder('id', 'UInt64'));
  });

  it('leaves placeholders alone for unsupported types (Array, Tuple, Map)', () => {
    const { sql } = format({
      sql: 'SELECT {a:Array(String)}',
      parameters: { a: ['x', 'y'] },
    });
    expect(sql).toMatch(/\{\s*a\s*:\s*Array\(String\)\s*\}/);
  });

  it('leaves NaN / Infinity numerics alone (they round-trip badly)', () => {
    const { sql } = format({
      sql: 'SELECT {x:Float64}',
      parameters: { x: NaN },
    });
    expect(sql).toMatch(placeholder('x', 'Float64'));
  });

  it('inlines multiple placeholders in a single query', () => {
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier} WHERE x = {x:Int32} AND y = {y:String}',
      parameters: { table: 't', x: 7, y: 'foo' },
    });
    const norm = normalize(sql);
    expect(norm).toContain('FROM t');
    expect(norm).toMatch(/x\s*=\s*7/);
    expect(norm).toContain("'foo'");
  });

  it('handles mixed inlined and preserved placeholders', () => {
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier} WHERE arr = {a:Array(Int32)}',
      parameters: { table: 't', a: [1, 2, 3] },
    });
    expect(normalize(sql)).toContain('FROM t');
    expect(sql).toMatch(/\{\s*a\s*:\s*Array\(Int32\)\s*\}/);
  });

  it('returns the inlined-but-unformatted string when the SQL does not parse', () => {
    // A deliberately mid-edit fragment with a leftover Array placeholder
    // that the parser may reject — we should still see the inlined parts
    // rather than throwing.
    const { sql } = format({
      sql: 'SELECT * FROM {table:Identifier} WHERE a = {a:Array(String)}',
      parameters: { table: 't', a: ['x'] },
    });
    expect(sql).toContain('FROM t');
  });

  it('runs the formatter on well-formed SQL', () => {
    const { sql } = format('SELECT a, b, c FROM t WHERE x = 1 AND y = 2 GROUP BY a ORDER BY b');
    expect(sql.length).toBeGreaterThan(0);
    expect(normalize(sql).toUpperCase()).toContain('SELECT');
    expect(normalize(sql).toUpperCase()).toContain('GROUP BY');
  });

  describe('residual parameters', () => {
    it('omits parameters when the input had none', () => {
      const result = format('SELECT 1');
      expect(result.parameters).toBeUndefined();
    });

    it('drops names whose every occurrence was inlined', () => {
      const result = format({
        sql: 'SELECT * FROM {table:Identifier} WHERE id = {id:UInt64}',
        parameters: { table: 't', id: 7 },
      });
      expect(result.parameters).toBeUndefined();
    });

    it('keeps names referenced by a non-inlinable placeholder', () => {
      const result = format({
        sql: 'SELECT {a:Array(Int32)}',
        parameters: { a: [1, 2, 3] },
      });
      expect(result.parameters).toEqual({ a: [1, 2, 3] });
    });

    it('keeps names referenced by both inlined and non-inlined placeholders', () => {
      // `p` is reused across an inlinable and a non-inlinable position —
      // the residual must keep `p` so the remaining placeholder still
      // resolves at execution time.
      const result = format({
        sql: 'SELECT {p:String}, {p:Array(String)}',
        parameters: { p: 'x' },
      });
      expect(result.parameters).toEqual({ p: 'x' });
    });

    it('keeps unused parameters that have no placeholder', () => {
      const result = format({
        sql: 'SELECT 1',
        parameters: { unused: 'value' },
      });
      expect(result.parameters).toEqual({ unused: 'value' });
    });

    it('drops only the inlined names from a mixed parameter map', () => {
      const result = format({
        sql: 'SELECT * FROM {table:Identifier} WHERE arr = {a:Array(Int32)}',
        parameters: { table: 't', a: [1, 2, 3] },
      });
      expect(result.parameters).toEqual({ a: [1, 2, 3] });
    });

    it('drops an unsafe-identifier value once it has been inlined as a quoted identifier', () => {
      const result = format({
        sql: 'SELECT * FROM {table:Identifier}',
        parameters: { table: 'spans; DROP TABLE x;--' },
      });
      // Unsafe identifiers are now inlined (quoted), so the name is
      // consumed and drops out of the residual.
      expect(result.parameters).toBeUndefined();
    });
  });
});

describe('bindStatement', () => {
  it('returns the executable and readable forms of one statement', () => {
    // Both come from a single placeholder scan; the readable form substitutes
    // the Array the executable one leaves for the driver.
    const { executable, readable } = bindStatement({
      sql: 'SELECT * FROM {table:Identifier} WHERE s IN {a:Array(String)} AND n = {n:UInt64}',
      parameters: { table: 'spans', a: ['web'], n: 7 },
    });
    expect(executable.sql).toBe('SELECT * FROM spans WHERE s IN {a:Array(String)} AND n = 7');
    expect(readable).toBe("SELECT * FROM spans WHERE s IN ['web'] AND n = 7");
  });

  it('leaves only the still-referenced names in the executable residual', () => {
    const { executable } = bindStatement({
      sql: 'SELECT * FROM {table:Identifier} WHERE s IN {a:Array(String)}',
      parameters: { table: 'spans', a: ['web'] },
    });
    expect(executable.parameters).toEqual({ a: ['web'] });
  });

  it('inlines the text of a decimal number and leaves other numeric text bound', () => {
    const { executable } = bindStatement({
      sql: 'SELECT {a:Float64}, {b:Float64}, {c:Int64}, {d:Float64}',
      parameters: { a: '1789511400000', b: '2.5e-3', c: '-5', d: '0x1F' },
    });
    expect(executable).toEqual({
      sql: 'SELECT 1789511400000, 2.5e-3, -5, {d:Float64}',
      parameters: { d: '0x1F' },
    });
  });

  it('binds at the placeholders a renderer recorded, without scanning the text', () => {
    const query = {
      sql: 'SELECT * FROM {t:Identifier} WHERE s IN {a:Array(String)}',
      parameters: { t: 'spans', a: ['web'] },
    };
    const placeholders = clickhouseDialect.scanPlaceholders(query.sql);
    const scan = vi.spyOn(clickhouseDialect, 'scanPlaceholders');
    try {
      const recorded = bindStatement({ ...query, placeholders });
      expect({ executable: recorded.executable, readable: recorded.readable }).toEqual({
        executable: {
          sql: 'SELECT * FROM spans WHERE s IN {a:Array(String)}',
          parameters: { a: ['web'] },
        },
        readable: "SELECT * FROM spans WHERE s IN ['web']",
      });
      expect(scan).not.toHaveBeenCalled();
    } finally {
      scan.mockRestore();
    }
  });

  it('agrees with the single-form helper for the executable statement', () => {
    const query = {
      sql: 'SELECT {s:String}, {a:Array(Int32)}',
      parameters: { s: 'x', a: [1, 2] },
    };
    const { executable } = bindStatement(query);
    expect(executable).toEqual(inlineSafeParameters(query.sql, query.parameters));
  });
});

describe('bindStatement readable form', () => {
  const readableOf = (sql: string, parameters: Record<string, unknown>) =>
    bindStatement({ sql, parameters }).readable;

  it('substitutes the scalar types the execution path already inlines', () => {
    const sql = readableOf(
      'SELECT * FROM {table:Identifier} WHERE name = {n:String} AND id = {id:UInt64}',
      { table: 'spans', n: 'web', id: 42 },
    );
    expect(sql).toBe("SELECT * FROM spans WHERE name = 'web' AND id = 42");
  });

  it('substitutes an Array parameter the execution path leaves to the driver', () => {
    const sql = readableOf('SELECT * FROM t WHERE s IN {a:Array(String)}', {
      a: ['web', "o'brien"],
    });
    expect(sql).toBe("SELECT * FROM t WHERE s IN ['web', 'o''brien']");
  });

  it('substitutes a Tuple parameter positionally', () => {
    const sql = readableOf('SELECT {t:Tuple(String, UInt64)}', {
      t: ['web', 3],
    });
    expect(sql).toBe("SELECT ('web', 3)");
  });

  it('substitutes a Map parameter via `map()` rather than brace-literal syntax', () => {
    // Braces are the placeholder grammar; a `{k: v}` literal would invite a
    // re-scan of the inlined SQL to read it back as a parameter.
    const sql = readableOf('SELECT {m:Map(String, UInt64)}', {
      m: { a: 1, b: 2 },
    });
    expect(sql).toBe("SELECT map('a', 1, 'b', 2)");
  });

  it('substitutes nested structural types', () => {
    const sql = readableOf('SELECT {a:Array(Tuple(String, Int8))}', {
      a: [
        ['x', 1],
        ['y', 2],
      ],
    });
    expect(sql).toBe("SELECT [('x', 1), ('y', 2)]");
  });

  it('unwraps Nullable and renders an absent value as NULL', () => {
    expect(readableOf('SELECT {s:Nullable(String)}', { s: 'x' })).toBe("SELECT 'x'");
    expect(readableOf('SELECT {s:Nullable(String)}', { s: null })).toBe('SELECT NULL');
  });

  it('keeps the placeholder when a single element refuses to render', () => {
    // A partially-substituted list would silently mean something else, so the
    // whole value keeps its placeholder.
    const sql = readableOf('SELECT {a:Array(Float64)}', { a: [1, NaN] });
    expect(sql).toMatch(/\{\s*a\s*:\s*Array\(Float64\)\s*\}/);
  });

  it('renders NULL only where the declared type admits it', () => {
    // A bare NULL spliced into an identifier position is unparseable, and for a
    // scalar it would disagree with the executable statement, which keeps the
    // placeholder — and `= NULL` is never true in ClickHouse regardless.
    expect(readableOf('SELECT {s:Nullable(String)}', { s: null })).toBe('SELECT NULL');
    expect(readableOf('SELECT * FROM {t:Identifier}', { t: null })).toMatch(
      placeholder('t', 'Identifier'),
    );
    expect(readableOf('SELECT {s:String}', { s: null })).toMatch(placeholder('s', 'String'));
  });

  it('requires a tuple value to match the declared arity', () => {
    // A short value would otherwise render as a narrower tuple — valid SQL that
    // is not the value that was bound.
    const sql = 'SELECT {t:Tuple(String, UInt64)}';
    expect(readableOf(sql, { t: ['web'] })).toContain('{t:Tuple(String, UInt64)}');
    expect(readableOf(sql, { t: ['web', 1, 2] })).toContain('{t:Tuple(String, UInt64)}');
    expect(readableOf(sql, { t: ['web', 1] })).toBe("SELECT ('web', 1)");
  });

  it('splits type arguments without tripping on a quoted comma', () => {
    expect(
      readableOf("SELECT {d:Array(DateTime64(3, 'UTC'))}", {
        d: ['2024-01-01 00:00:00'],
      }),
    ).toBe("SELECT ['2024-01-01 00:00:00']");
  });

  it('keeps the placeholder when no value is bound', () => {
    const sql = readableOf('SELECT * FROM t WHERE id = {id:UInt64}', {});
    expect(sql).toMatch(placeholder('id', 'UInt64'));
  });
});
