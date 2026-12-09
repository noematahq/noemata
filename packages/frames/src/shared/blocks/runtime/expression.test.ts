import { describe, expect, test } from 'vitest';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';

describe('parseExpression', () => {
  test('parses a valid expression', () => {
    const result = parseExpression({ '@expr/query': { sql: 'SELECT 1' } });
    expect(result).toEqual({ type: '@expr/query', input: { sql: 'SELECT 1' } });
  });

  test('throws for zero keys', () => {
    expect(() => parseExpression({} as any)).toThrow('expected exactly one @expr/ key');
  });

  test('throws for multiple keys', () => {
    expect(() => parseExpression({ '@expr/a': {}, '@expr/b': {} } as any)).toThrow(
      'expected exactly one @expr/ key',
    );
  });

  test('throws for non-@expr/ key', () => {
    expect(() => parseExpression({ query: {} } as any)).toThrow('does not start with "@expr/"');
  });
});

describe('isExpression', () => {
  test('returns true for valid expressions', () => {
    expect(isExpression({ '@expr/query': { sql: 'SELECT 1' } })).toBe(true);
    expect(isExpression({ '@expr/state': { key: 'filter' } })).toBe(true);
  });

  test('returns false for non-expressions', () => {
    expect(isExpression(null)).toBe(false);
    expect(isExpression(undefined)).toBe(false);
    expect(isExpression('string')).toBe(false);
    expect(isExpression(42)).toBe(false);
    expect(isExpression([])).toBe(false);
    expect(isExpression({})).toBe(false);
    expect(isExpression({ '@block/panel': {} })).toBe(false);
    expect(isExpression({ '@element/card': {} })).toBe(false);
    expect(isExpression({ '@expr/a': {}, '@expr/b': {} })).toBe(false);
  });
});
