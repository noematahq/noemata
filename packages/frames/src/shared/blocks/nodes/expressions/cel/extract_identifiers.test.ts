import { describe, expect, test } from 'vitest';
import { compileCEL } from './compile.ts';

const ids = (expr: string) => [...compileCEL(expr).identifiers].sort();

describe('extractCELIdentifiers', () => {
  test('bare identifier', () => {
    expect(ids('x')).toEqual(['x']);
  });

  test('arithmetic across two identifiers', () => {
    expect(ids('x + y')).toEqual(['x', 'y']);
  });

  test('deduplicates repeated references', () => {
    expect(ids('x + x * x')).toEqual(['x']);
  });

  test('literal-only expression has no identifiers', () => {
    expect(ids('1 + 2')).toEqual([]);
    expect(ids('"hello"')).toEqual([]);
    expect(ids('true')).toEqual([]);
  });

  test('member access roots: only the leftmost id is captured', () => {
    expect(ids('a.b.c')).toEqual(['a']);
  });

  test('function call arguments contribute identifiers', () => {
    expect(ids('coalesce(x, y)')).toEqual(['x', 'y']);
  });

  test('nested ternary and stdlib', () => {
    expect(ids('if_else(x > 0, x, y)').sort()).toEqual(['x', 'y']);
  });

  test('logical and comparison ops capture both sides', () => {
    expect(ids('x > 0 && y < 1')).toEqual(['x', 'y']);
  });

  test('unary minus captures the operand', () => {
    expect(ids('-x')).toEqual(['x']);
  });
});
