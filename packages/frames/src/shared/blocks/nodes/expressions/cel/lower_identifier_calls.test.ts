import { describe, expect, test } from 'vitest';
import type { DataType } from '@uwdata/flechette';
import { float64, Type, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { CELArityError, CELSyntaxError, CELUnknownIdentifierError } from './cel_errors.ts';
import { compileCEL } from './compile.ts';
import { evaluateCELColumn } from './evaluate_column.ts';
import { planCommonSubexpressions } from './extract_common.ts';
import type { CELContextVar } from './schema.ts';

const run = (
  expression: string,
  columns: Record<string, unknown[]>,
  columnTypes?: Record<string, DataType>,
  contextValues?: Record<string, CELContextVar>,
) =>
  evaluateCELColumn(
    compileCEL(expression),
    Table.fromArrays(columns, { types: columnTypes }),
    contextValues,
  );

const ids = (expression: string) => [...compileCEL(expression).identifiers].sort();

describe('id() — identifiers spelled as a string', () => {
  test('reads a column whose name is not a legal CEL identifier', () => {
    const out = run(
      'id("status code") + 1',
      { 'status code': [1, 2] },
      { 'status code': float64() },
    );
    expect([...out]).toEqual([2, 3]);
  });

  test('a dotted name is the column itself, not member access', () => {
    const columns = { 'http.status_code': [200, 404] };
    const out = run('id("http.status_code")', columns, { 'http.status_code': float64() });
    expect([...out]).toEqual([200, 404]);
  });

  test('behaves exactly like the inline identifier for a name that has both spellings', () => {
    const columns = { x: [1, 2, 3] };
    const types = { x: float64() };
    expect([...run('id("x") * 2', columns, types)]).toEqual([...run('x * 2', columns, types)]);
  });

  test('contributes the literal name to the extracted identifiers', () => {
    expect(ids('id("a b") + x')).toEqual(['a b', 'x']);
  });

  test('the column type flows into the output type like a bare identifier', () => {
    const out = run('id("a b") > 1', { 'a b': [1, 2] }, { 'a b': float64() });
    expect(out.type.typeId).toBe(Type.Bool);
  });

  test('resolves a context variable whose key is not a legal identifier', () => {
    const out = run(
      'id("noemata.env")',
      { x: [1, 2] },
      { x: float64() },
      { 'noemata.env': { value: 'prod', type: utf8() } },
    );
    expect([...out]).toEqual(['prod', 'prod']);
  });

  test('null handling follows Policy A, as for any identifier', () => {
    const out = run('is_null(id("a b"))', { 'a b': [1, null] }, { 'a b': float64() });
    expect([...out]).toEqual([false, true]);
  });

  test('an aggregate folds over the named column', () => {
    const out = run('mean(id("a b"))', { 'a b': [1, 2, 4] }, { 'a b': float64() });
    expect([...out]).toEqual([7 / 3, 7 / 3, 7 / 3]);
  });

  test('field access applies to the named column, not to the id() call', () => {
    const out = run('json(id("a.b")).status', { 'a.b': ['{"status":204}'] }, { 'a.b': utf8() });
    expect([...out].map(Number)).toEqual([204]);
  });

  test('a repeated id() stays trivial — no common-subexpression slot', () => {
    const compiled = compileCEL('id("a b") + id("a b")');
    expect(planCommonSubexpressions(compiled.ast, compiled.identifiers).slotIds).toEqual([]);
  });

  test('a name holding the common-subexpression key delimiters is still its own subexpression', () => {
    // `[a, b]` and `[id("a,id:b")]` must not share a memoized slot —
    // see the forged-key case in `extract_common.test.ts`.
    const out = run(
      'size([a, b]) + size([id("a,id:b")])',
      { a: [1], b: [2], 'a,id:b': [3] },
      { a: float64(), b: float64(), 'a,id:b': float64() },
    );
    expect([...out].map(Number)).toEqual([3]);
  });
});

describe('id() — rejections', () => {
  test('an unknown name throws CELUnknownIdentifierError quoting the literal', () => {
    const call = () => run('id("no such column")', { x: [1] }, { x: float64() });
    expect(call).toThrow(CELUnknownIdentifierError);
    expect(call).toThrow(/CEL identifier "no such column" is not defined/);
  });

  test('a non-literal name throws CELSyntaxError', () => {
    // The name is resolved before any row is evaluated, so it cannot
    // come from a column, a concatenation, or another id().
    expect(() => compileCEL('id(x)')).toThrow(CELSyntaxError);
    expect(() => compileCEL('id("a" + "b")')).toThrow(CELSyntaxError);
    expect(() => compileCEL('id(1)')).toThrow(CELSyntaxError);
    expect(() => compileCEL('id(id("x"))')).toThrow(CELSyntaxError);
  });

  test('wrong arity throws CELArityError', () => {
    expect(() => compileCEL('id()')).toThrow(CELArityError);
    expect(() => compileCEL('id("a", "b")')).toThrow(CELArityError);
  });

  test('the receiver form is rejected with the call-form guidance', () => {
    expect(() => compileCEL('x.id("y")')).toThrow(CELSyntaxError);
    expect(() => compileCEL('x.id("y")')).toThrow(/id\(\) is not a method/);
  });
});
