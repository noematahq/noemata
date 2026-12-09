import { describe, expect, test } from 'vitest';
import { Type } from '@uwdata/flechette';
import {
  buildInferredColumn,
  HeterogeneousColumnError,
} from '@noemata/table/build_inferred_column.ts';

describe('buildInferredColumn', () => {
  test('uniform numbers → Float64', () => {
    const col = buildInferredColumn([1, 2, 3]);
    expect(col.type.typeId).toBe(Type.Float);
    expect([...col]).toEqual([1, 2, 3]);
  });

  test('uniform bigints → Int', () => {
    const col = buildInferredColumn([1n, 2n, 3n]);
    expect(col.type.typeId).toBe(Type.Int);
    expect([...col]).toEqual([1n, 2n, 3n]);
  });

  test('uniform strings → Utf8 / dictionary', () => {
    const col = buildInferredColumn(['a', 'b']);
    expect([...col]).toEqual(['a', 'b']);
  });

  test('uniform booleans → Bool', () => {
    const col = buildInferredColumn([true, false, true]);
    expect(col.type.typeId).toBe(Type.Bool);
    expect([...col]).toEqual([true, false, true]);
  });

  test('uniform Dates: column rebuilds without error', () => {
    const a = new Date('2026-01-01T00:00:00Z');
    const b = new Date('2026-02-01T00:00:00Z');
    const col = buildInferredColumn([a, b]);
    expect(col.length).toBe(2);
  });

  test('mixed bigint + number → Float64 (safe bigints downcast)', () => {
    const col = buildInferredColumn([1n, 2, 3n]);
    expect(col.type.typeId).toBe(Type.Float);
    expect([...col]).toEqual([1, 2, 3]);
  });

  test('null/undefined cells coexist with primitives', () => {
    const col = buildInferredColumn([1, null, 3, undefined]);
    expect([...col]).toEqual([1, null, 3, null]);
  });

  test('all-null → Null-typed column', () => {
    const col = buildInferredColumn([null, null]);
    expect(col.type.typeId).toBe(Type.Null);
  });

  test('empty → Null-typed column', () => {
    const col = buildInferredColumn([]);
    expect(col.type.typeId).toBe(Type.Null);
  });

  test('mixed string + number throws HeterogeneousColumnError', () => {
    try {
      buildInferredColumn([1, 'two']);
      throw new Error('expected throw');
    } catch (err) {
      expect(HeterogeneousColumnError.is(err)).toBe(true);
      const e = err as HeterogeneousColumnError;
      expect(e.index).toBe(1);
      expect(e.kinds).toEqual(['number', 'string']);
    }
  });

  test('a truly unsupported value (function) throws HeterogeneousColumnError with describe()', () => {
    try {
      buildInferredColumn([() => 1]);
      throw new Error('expected throw');
    } catch (err) {
      expect(HeterogeneousColumnError.is(err)).toBe(true);
      expect((err as HeterogeneousColumnError).index).toBe(0);
    }
  });

  describe('structured values build native nested columns', () => {
    test('all objects → native Struct (fields unioned, missing keys null)', () => {
      const col = buildInferredColumn([{ a: 1 }, { a: 2, b: 3 }]);
      expect(col.type.typeId).toBe(Type.Struct);
      expect(col.toArray()).toEqual([
        { a: 1, b: null },
        { a: 2, b: 3 },
      ]);
    });

    test('all arrays → native List', () => {
      const col = buildInferredColumn([['a', 'b'], ['c']]);
      expect(col.type.typeId).toBe(Type.List);
      expect(col.toArray()).toEqual([['a', 'b'], ['c']]);
    });

    test('object + scalar mixed throws (the union case, deferred)', () => {
      expect(() => buildInferredColumn([{ a: 1 }, 5])).toThrow(HeterogeneousColumnError);
    });

    test('a list with mixed-type elements throws', () => {
      expect(() => buildInferredColumn([[1, 'x']])).toThrow(HeterogeneousColumnError);
    });

    test('a struct field whose type varies by row throws', () => {
      expect(() => buildInferredColumn([{ a: 1 }, { a: 'x' }])).toThrow(HeterogeneousColumnError);
    });

    test('all-empty arrays build a List (placeholder element type), not a crash', () => {
      const col = buildInferredColumn([[], []]);
      expect(col.type.typeId).toBe(Type.List);
      expect(col.toArray()).toEqual([[], []]);
    });

    test('a list mixing bigint and number elements downcasts to a Float64 list', () => {
      const col = buildInferredColumn([[1n, 2.5]]);
      expect(col.type.typeId).toBe(Type.List);
      expect([...col].map((cell) => [...(cell as Iterable<number>)])).toEqual([[1, 2.5]]);
    });

    test('a struct field that is null in every row builds (not a misleading heterogeneous error)', () => {
      const col = buildInferredColumn([{ a: null }, { a: null }]);
      expect(col.type.typeId).toBe(Type.Struct);
      expect(col.toArray()).toEqual([{ a: null }, { a: null }]);
    });

    test('a struct field mixing a CEL int (bigint) and a double promotes to Float64', () => {
      const col = buildInferredColumn([{ v: 1n }, { v: 2.5 }]);
      expect(col.type.typeId).toBe(Type.Struct);
      expect(col.toArray()).toEqual([{ v: 1 }, { v: 2.5 }]);
    });
  });
});
