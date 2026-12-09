import { describe, expect, test, vi } from 'vitest';
import type { DataType } from '@uwdata/flechette';
import { float64, int64, Type, utf8 } from '@uwdata/flechette';
import { HeterogeneousColumnError } from '@noemata/table/build_inferred_column.ts';
import { CodecDecodeError } from '@noemata/table/codec_errors.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { nestTable } from '@noemata/table/ops/nest.ts';
import { CELTypeError } from './cel_errors.ts';
import { compileCEL } from './compile.ts';
import { evaluateCELColumn } from './evaluate_column.ts';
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

describe('evaluateCELColumn', () => {
  test('per-row arithmetic against a Float64 column', () => {
    const out = run('x + 1', { x: [1, 2, 3] }, { x: float64() });
    expect(out.type.typeId).toBe(Type.Float);
    expect([...out]).toEqual([2, 3, 4]);
  });

  test('null operand propagates per Policy A', () => {
    const out = run('x + 1', { x: [1, null, 3] }, { x: float64() });
    expect([...out]).toEqual([2, null, 4]);
  });

  test('comparison yields a Bool column', () => {
    const out = run('x > 1', { x: [1, 2, 3] }, { x: float64() });
    expect(out.type.typeId).toBe(Type.Bool);
    expect([...out]).toEqual([false, true, true]);
  });

  test('integer Int64 column + integer literal stays Int64; cells iterate as bigint', () => {
    const out = run('x + 10', { x: [1n, 2n, 3n] }, { x: int64() });
    expect(out.type.typeId).toBe(Type.Int);
    expect([...out].map(Number)).toEqual([11, 12, 13]);
  });

  test('context value participates by name', () => {
    const out = run(
      'x + k',
      { x: [1, 2] },
      { x: float64() },
      { k: { value: 100, type: float64() } },
    );
    expect([...out]).toEqual([101, 102]);
  });

  test('row count is driven by the source table when no columns are referenced', () => {
    // `1 + 2` references no columns; the column length still mirrors
    // the source table's row count.
    const out = run('1 + 2', { dummy: [0, 0, 0, 0] });
    expect(out.length).toBe(4);
    expect([...out].map(Number)).toEqual([3, 3, 3, 3]);
  });

  test('output type defers to runtime inference when static type is Null', () => {
    // `size(s)` resolves to nullType statically (unknown stdlib path),
    // so the column build infers from values — here, bigints from CEL.
    const out = run('size(s)', { s: ['ab', 'hello'] }, { s: utf8() });
    expect([...out].map(Number)).toEqual([2, 5]);
  });

  test('coalesce is lazy: second arg is not evaluated when the first is non-null', () => {
    // 1 / 0 would surface as a runtime error if evaluated; coalesce
    // never reaches it because x is non-null for all rows.
    const out = run('coalesce(x, 1 / 0)', { x: [1, 2, 3] }, { x: float64() });
    expect([...out]).toEqual([1, 2, 3]);
  });

  test('ternary with null condition takes the else branch', () => {
    const out = run('x > 0 ? 1.0 : 0.0', { x: [1, null, -1] }, { x: float64() });
    expect([...out]).toEqual([1, 0, 0]);
  });
});

describe('evaluateCELColumn — aggregates (global mean)', () => {
  describe('the fold', () => {
    test('mean(x) folds once and broadcasts to every row', () => {
      const out = run('mean(x)', { x: [1, 2, 4] }, { x: float64() });
      expect(out.type.typeId).toBe(Type.Float);
      expect([...out]).toEqual([7 / 3, 7 / 3, 7 / 3]);
    });

    test('mean skips nulls (SQL-aligned)', () => {
      const out = run('mean(x)', { x: [1, null, 3] }, { x: float64() });
      expect([...out]).toEqual([2, 2, 2]);
    });

    test('mean over an all-null column is null', () => {
      const out = run('mean(x)', { x: [null, null] }, { x: float64() });
      expect([...out]).toEqual([null, null]);
    });

    test('mean over a zero-row column yields an empty column', () => {
      const out = run('mean(x)', { x: [] }, { x: float64() });
      expect(out.length).toBe(0);
    });

    test('Int64 input folds to a Float64 result (bigint→number coercion)', () => {
      const out = run('mean(x)', { x: [1n, 2n, 4n] }, { x: int64() });
      expect(out.type.typeId).toBe(Type.Float);
      expect([...out]).toEqual([7 / 3, 7 / 3, 7 / 3]);
    });
  });

  describe('aggregate as an operand', () => {
    test('x - mean(x) yields deviations that sum to ~0', () => {
      const out = run('x - mean(x)', { x: [1, 2, 3] }, { x: float64() });
      expect([...out]).toEqual([-1, 0, 1]);
    });

    test('3 - mean(x): literal on the left of the aggregate', () => {
      const out = run('3 - mean(x)', { x: [1, 2, 3] }, { x: float64() });
      expect([...out]).toEqual([1, 1, 1]);
    });

    test('mean(x) - 3: aggregate on the left of the literal', () => {
      const out = run('mean(x) - 3', { x: [1, 2, 3] }, { x: float64() });
      expect([...out]).toEqual([-1, -1, -1]);
    });

    test('x / mean(x) yields per-row ratios', () => {
      const out = run('x / mean(x)', { x: [2, 4, 6] }, { x: float64() });
      expect([...out]).toEqual([0.5, 1, 1.5]);
    });
  });

  describe('aggregate over an inner expression', () => {
    test('mean(x * 2) equals 2·mean(x)', () => {
      const out = run('mean(x * 2)', { x: [1, 2, 3] }, { x: float64() });
      expect([...out]).toEqual([4, 4, 4]);
    });

    test('mean(a + b) folds over columns absent from the outer expression', () => {
      const out = run('mean(a + b)', { a: [1, 2], b: [10, 20] }, { a: float64(), b: float64() });
      expect([...out]).toEqual([16.5, 16.5]);
    });

    test('null-skip vs explicit fill: mean(x) ≠ mean(coalesce(x, 0))', () => {
      const skip = run('mean(x)', { x: [1, null, 3] }, { x: float64() });
      const fill = run('mean(coalesce(x, 0))', { x: [1, null, 3] }, { x: float64() });
      expect([...skip]).toEqual([2, 2, 2]);
      expect([...fill]).toEqual([4 / 3, 4 / 3, 4 / 3]);
    });
  });

  describe('multiple aggregates', () => {
    test('mean(x) + mean(y): two distinct aggregates fold and bind independently', () => {
      const out = run(
        'mean(x) + mean(y)',
        { x: [1, 2, 3], y: [10, 20, 30] },
        { x: float64(), y: float64() },
      );
      expect([...out]).toEqual([22, 22, 22]);
    });

    test('mean(x) / mean(y)', () => {
      const out = run(
        'mean(x) / mean(y)',
        { x: [5, 10, 15], y: [1, 2, 3] },
        { x: float64(), y: float64() },
      );
      expect([...out]).toEqual([5, 5, 5]);
    });

    test('mean(x) + mean(x): a repeated aggregate is correct (no CSE required)', () => {
      const out = run('mean(x) + mean(x)', { x: [1, 2, 3] }, { x: float64() });
      expect([...out]).toEqual([4, 4, 4]);
    });

    test('mean(x) + mean(x * 2): same column, different inner expressions', () => {
      const out = run('mean(x) + mean(x * 2)', { x: [1, 2, 3] }, { x: float64() });
      expect([...out]).toEqual([6, 6, 6]);
    });

    test('three aggregates fold in a single pass', () => {
      const out = run(
        'mean(x) + mean(y) + mean(z)',
        { x: [1, 2, 3], y: [10, 20, 30], z: [100, 200, 300] },
        { x: float64(), y: float64(), z: float64() },
      );
      expect([...out]).toEqual([222, 222, 222]);
    });

    test('(x - mean(x)) / mean(y): per-row column mixed with two aggregates', () => {
      const out = run(
        '(x - mean(x)) / mean(y)',
        { x: [1, 2, 3], y: [2, 2, 2] },
        { x: float64(), y: float64() },
      );
      expect([...out]).toEqual([-0.5, 0, 0.5]);
    });
  });

  describe('interaction with other bindings', () => {
    test('an aggregate coexists with a context variable', () => {
      const out = run(
        'mean(x) + k',
        { x: [1, 2, 3] },
        { x: float64() },
        { k: { value: 100, type: float64() } },
      );
      expect([...out]).toEqual([102, 102, 102]);
    });

    test('aggregate in a predicate (QUALIFY-like): x > mean(x)', () => {
      const out = run('x > mean(x)', { x: [1, 2, 3] }, { x: float64() });
      expect(out.type.typeId).toBe(Type.Bool);
      expect([...out]).toEqual([false, false, true]);
    });

    test('a column named like a synthetic agg id does not collide with the fold', () => {
      // `__agg_0` is the default synthetic id; a real column of that name
      // must not be overwritten by (nor overwrite) the folded mean.
      const out = run(
        'mean(x) + __agg_0',
        { x: [1, 2, 3], __agg_0: [10, 20, 30] },
        { x: float64(), __agg_0: float64() },
      );
      expect([...out]).toEqual([12, 22, 32]);
    });

    test('a context var named like a synthetic agg id does not collide with the fold', () => {
      const out = run(
        'mean(x) + __agg_0',
        { x: [1, 2, 3] },
        { x: float64() },
        { __agg_0: { value: 100, type: float64() } },
      );
      expect([...out]).toEqual([102, 102, 102]);
    });
  });
});

describe('evaluateCELColumn — json() and common-subexpression elimination', () => {
  test('json(x).field extracts a scalar per row; null propagates', () => {
    const out = run('json(s).a', { s: ['{"a":1}', '{"a":5}', null] }, { s: utf8() });
    expect([...out].map((v) => (v == null ? null : Number(v)))).toEqual([1, 5, null]);
  });

  test('json() decodes nested values reachable by a path', () => {
    const out = run('json(s).user.name', { s: ['{"user":{"name":"ada"}}'] }, { s: utf8() });
    expect([...out]).toEqual(['ada']);
  });

  test('malformed JSON throws CodecDecodeError', () => {
    expect(() => run('json(s).a', { s: ['{bad'] }, { s: utf8() })).toThrow(CodecDecodeError);
  });

  test('a non-string operand throws CELTypeError', () => {
    expect(() => run('json(x).a', { x: [1] }, { x: float64() })).toThrow(CELTypeError);
  });

  test('repeated json(x) in one expression is parsed once per row', () => {
    const compiled = compileCEL('json(s).a + json(s).b');
    const table = Table.fromArrays({ s: ['{"a":1,"b":2}'] }, { types: { s: utf8() } });
    const spy = vi.spyOn(JSON, 'parse');
    const out = evaluateCELColumn(compiled, table);
    expect([...out].map(Number)).toEqual([3]);
    expect(spy).toHaveBeenCalledTimes(1); // deduped: one parse, not two
    spy.mockRestore();
  });

  test('the memo resets per row (no value leaks across rows)', () => {
    const out = run('json(s).a + json(s).a', { s: ['{"a":1}', '{"a":100}'] }, { s: utf8() });
    expect([...out].map(Number)).toEqual([2, 200]);
  });

  test('CSE preserves laziness: a shared subexpression in an untaken branch is skipped', () => {
    // `x / y` appears twice but only in the else branch; row 1 takes the
    // then branch, so the bigint division by zero is never reached. Eager
    // hoisting would throw on row 1 — this asserts it does not.
    const out = run(
      'c == 0 ? 0 : (x / y + x / y)',
      { c: [1n, 0n], x: [10n, 10n], y: [2n, 0n] },
      { c: int64(), x: int64(), y: int64() },
    );
    expect([...out].map(Number)).toEqual([10, 0]);
  });

  test('a column named like a synthetic CSE id survives the per-row reset', () => {
    // `__cse_0` is the default slot id; minting salts it so the real
    // column of that name is neither overwritten nor read as the memo.
    const out = run(
      'json(s).a + json(s).a + __cse_0',
      { s: ['{"a":1}'], __cse_0: [10] },
      { s: utf8(), __cse_0: float64() },
    );
    expect([...out].map(Number)).toEqual([12]);
  });
});

describe('evaluateCELColumn — codec-aware typing', () => {
  /** A `json`-codec column over the given JSON-text cells. */
  const jsonColumn = (name: string, cells: readonly string[]) =>
    Table.fromColumns([[name, Column.fromArray(cells, utf8()).withMeta({ codec: 'json' })]]);

  test('a json-codec input column decodes for field access', () => {
    const out = evaluateCELColumn(
      compileCEL('jc.a + 1'),
      jsonColumn('jc', ['{"a":10}', '{"a":20}']),
    );
    expect([...out].map(Number)).toEqual([11, 21]);
  });

  test('an aggregate over a json-codec column of numbers is no longer statically rejected', () => {
    // Pre codec-awareness `jc` was typed Utf8, so `mean(jc)` threw a
    // CELTypeError at check time. Now `jc` is dynamic, so the static
    // numeric check defers and the decoded numbers fold normally.
    const out = evaluateCELColumn(compileCEL('mean(jc)'), jsonColumn('jc', ['1', '2', '3']));
    expect([...out]).toEqual([2, 2, 2]);
  });

  test('json() on an already-decoded value throws (no implicit re-parse)', () => {
    // `jc` cells decode to objects, so json(jc) gets a non-string operand.
    expect(() => evaluateCELColumn(compileCEL('json(jc)'), jsonColumn('jc', ['{"a":1}']))).toThrow(
      CELTypeError,
    );
  });
});

describe('evaluateCELColumn — structured output (native nested columns)', () => {
  test('a map literal builds a native Struct column', () => {
    const out = run("{ 'a': x, 'b': x + 1.0 }", { x: [10.5, 20.5] }, { x: float64() });
    expect(out.type.typeId).toBe(Type.Struct);
    expect(out.toArray()).toEqual([
      { a: 10.5, b: 11.5 },
      { a: 20.5, b: 21.5 },
    ]);
  });

  test('json() returning objects builds a native Struct column', () => {
    const out = run('json(s)', { s: ['{"a":1,"b":2}', '{"a":3,"b":4}'] }, { s: utf8() });
    expect(out.type.typeId).toBe(Type.Struct);
    expect(out.toArray()).toEqual([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
  });

  test('a list literal builds a native List column', () => {
    // A List of a numeric element type materializes cells as typed-array
    // views (native Arrow), so compare element-wise.
    const out = run('[x, x + 1.0]', { x: [10.5, 20.5] }, { x: float64() });
    expect(out.type.typeId).toBe(Type.List);
    expect([...out].map((cell) => [...(cell as Iterable<number>)])).toEqual([
      [10.5, 11.5],
      [20.5, 21.5],
    ]);
  });

  test('a list of strings materializes as plain arrays', () => {
    const out = run('[s, s]', { s: ['a', 'b'] }, { s: utf8() });
    expect(out.type.typeId).toBe(Type.List);
    expect(out.toArray()).toEqual([
      ['a', 'a'],
      ['b', 'b'],
    ]);
  });

  test('a list of mixed-type elements throws (union deferred)', () => {
    expect(() => run('[x, s]', { x: [1], s: ['a'] }, { x: float64(), s: utf8() })).toThrow(
      HeterogeneousColumnError,
    );
  });

  test('an object whose field type varies by row throws (union deferred)', () => {
    expect(() =>
      run(
        "{ 'v': if_else(x > 0, x, s) }",
        { x: [1, -1], s: ['a', 'b'] },
        { x: float64(), s: utf8() },
      ),
    ).toThrow(HeterogeneousColumnError);
  });

  test('a json() array of empty arrays builds a List, not a crash', () => {
    const out = run('json(s)', { s: ['[]', '[]'] }, { s: utf8() });
    expect(out.type.typeId).toBe(Type.List);
    expect(out.toArray()).toEqual([[], []]);
  });
});

describe('evaluateCELColumn — dynamic-value interop', () => {
  test('`in` matches a JSON-number array element against an int literal', () => {
    // The literal `2` is a bigint, the JSON array holds JS numbers; `in`
    // coerces like `==` does.
    const out = run('2 in json(s)', { s: ['[1,2,3]', '[4,5,6]'] }, { s: utf8() });
    expect([...out]).toEqual([true, false]);
  });

  test('coalesce over a dynamic arm infers from runtime values instead of committing to the fill type', () => {
    // The fill is an int literal but the json field is a string; committing
    // the column to Int would crash the build — instead it stays dynamic
    // and the string values build a Utf8 column.
    const out = run('coalesce(json(s).a, 0)', { s: ['{"a":"hi"}', '{"a":"yo"}'] }, { s: utf8() });
    expect([...out]).toEqual(['hi', 'yo']);
  });
});

describe('evaluateCELColumn — nested (table-codec) columns', () => {
  test('referencing a nested column is refused with the unnest remedy', () => {
    const nested = nestTable(Table.fromArrays({ sid: ['a', 'a'], v: [1, 2] }), ['sid'], 'series');
    expect(() => evaluateCELColumn(compileCEL('series'), nested)).toThrow(
      'holds nested tables and cannot be used in a CEL expression — unnest it first',
    );
  });

  test('unreferenced nested columns do not block evaluation', () => {
    const nested = nestTable(Table.fromArrays({ sid: ['a', 'a'], v: [1, 2] }), ['sid'], 'series');
    const out = evaluateCELColumn(compileCEL('sid + "!"'), nested);
    expect([...out]).toEqual(['a!']);
  });
});
