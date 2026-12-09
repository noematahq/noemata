import { afterEach, describe, expect, it } from 'vitest';
import {
  CAPTURED_SQL_MAX_LENGTH,
  DEFAULT_STATEMENT_POLICY,
  PARAMETERS_MAX_LENGTH,
  captureJSON,
  captureStatement,
  extractDbOperation,
  formatParameters,
  formatStatement,
  setStatementPolicy,
} from './statement_capture.ts';

const SQL = 'SELECT name FROM users WHERE id = {id:UInt64} AND tenant = {tenant:String}';

afterEach(() => {
  setStatementPolicy(DEFAULT_STATEMENT_POLICY);
});

describe('formatStatement', () => {
  it('keeps placeholders in the default (parameterized) mode', () => {
    expect(formatStatement(SQL, { id: 42, tenant: 'acme' })).toBe(SQL);
  });

  it('inlines parameter values in full mode', () => {
    setStatementPolicy({ mode: 'full' });
    expect(formatStatement(SQL, { id: 42, tenant: "ac'me" })).toBe(
      "SELECT name FROM users WHERE id = 42 AND tenant = 'ac''me'",
    );
  });

  it('returns undefined when capture is disabled', () => {
    setStatementPolicy({ mode: 'none' });
    expect(formatStatement(SQL, { id: 42 })).toBeUndefined();
  });

  it('truncates to the configured max_length with a suffix', () => {
    setStatementPolicy({ mode: 'parameterized', max_length: 6 });
    expect(formatStatement('SELECT 1234567890')).toBe('SELECT…[+11 chars]');
  });

  it('leaves unknown placeholders intact in full mode', () => {
    setStatementPolicy({ mode: 'full' });
    expect(formatStatement('SELECT {missing:String}', {})).toBe('SELECT {missing:String}');
  });
});

describe('formatParameters', () => {
  it('serializes the bag in full mode', () => {
    setStatementPolicy({ mode: 'full' });
    expect(formatParameters({ id: 42, tenant: 'acme' })).toBe('{"id":42,"tenant":"acme"}');
  });

  it('captures nothing outside full mode', () => {
    // Same gate as literal values in statement text.
    expect(formatParameters({ id: 42 })).toBeUndefined();
    setStatementPolicy({ mode: 'none' });
    expect(formatParameters({ id: 42 })).toBeUndefined();
  });

  it('returns undefined for an empty or absent bag', () => {
    setStatementPolicy({ mode: 'full' });
    expect(formatParameters({})).toBeUndefined();
    expect(formatParameters(undefined)).toBeUndefined();
  });

  it('drops a bag past the size cap rather than truncating it', () => {
    // Truncated JSON is unparseable, so an oversized bag is dropped whole.
    setStatementPolicy({ mode: 'full' });
    const oversized = { values: Array.from({ length: PARAMETERS_MAX_LENGTH }, (_, i) => i) };
    expect(formatParameters(oversized)).toBeUndefined();
  });
});

describe('captureJSON', () => {
  it('serializes a bag or list in the default mode', () => {
    expect(captureJSON({ id: 7 }, PARAMETERS_MAX_LENGTH)).toBe('{"id":7}');
    expect(captureJSON([{ sql: 'a = 1' }], CAPTURED_SQL_MAX_LENGTH)).toBe('[{"sql":"a = 1"}]');
  });

  it('captures nothing under none, for an empty value, or past the size cap', () => {
    expect(captureJSON({}, PARAMETERS_MAX_LENGTH)).toBeUndefined();
    expect(captureJSON([], PARAMETERS_MAX_LENGTH)).toBeUndefined();
    expect(captureJSON(undefined, PARAMETERS_MAX_LENGTH)).toBeUndefined();
    expect(captureJSON({ values: Array.from({ length: 64 }, (_, i) => i) }, 16)).toBeUndefined();
    setStatementPolicy({ mode: 'none' });
    expect(captureJSON({ id: 7 }, PARAMETERS_MAX_LENGTH)).toBeUndefined();
  });
});

describe('captureStatement', () => {
  const INLINED = "SELECT * FROM t WHERE s = 'web'";
  const PARAMETERIZED = 'SELECT * FROM t WHERE s = {s:String}';

  it('prefers the value-substituted statement', () => {
    expect(captureStatement(INLINED, PARAMETERIZED)).toBe(INLINED);
  });

  it('captures nothing under the none policy', () => {
    // These attributes are statement text, so the mode that promises never to
    // capture statement text has to reach them.
    setStatementPolicy({ mode: 'none' });
    expect(captureStatement(INLINED, PARAMETERIZED)).toBeUndefined();
  });

  it('falls back to the parameterized form past the size ceiling', () => {
    // Substituting a large IN list is unbounded in a way the statement is not;
    // a clipped statement would be neither runnable nor parseable, so the
    // values are what gets dropped.
    const oversized = `SELECT * FROM t WHERE s IN [${"'x',".repeat(CAPTURED_SQL_MAX_LENGTH)}]`;
    expect(oversized.length).toBeGreaterThan(CAPTURED_SQL_MAX_LENGTH);
    expect(captureStatement(oversized, PARAMETERIZED)).toBe(PARAMETERIZED);
  });
});

describe('extractDbOperation', () => {
  it('returns the leading keyword uppercased', () => {
    expect(extractDbOperation('select 1')).toBe('SELECT');
    expect(extractDbOperation('  INSERT INTO t VALUES (1)')).toBe('INSERT');
  });

  it('skips leading comments', () => {
    expect(extractDbOperation('-- a comment\nSELECT 1')).toBe('SELECT');
  });

  it('treats a leading CTE prelude as the SELECT it wraps', () => {
    expect(extractDbOperation('WITH x AS (SELECT 1) SELECT * FROM x')).toBe('SELECT');
    expect(extractDbOperation('/* block */ WITH x AS (SELECT 1) SELECT * FROM x')).toBe('SELECT');
  });

  it('returns undefined when no keyword is present', () => {
    expect(extractDbOperation('   ')).toBeUndefined();
  });
});
