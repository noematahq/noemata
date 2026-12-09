import { describe, expect, test } from 'vitest';
import { float64, int64, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { filterTable } from '@noemata/table/ops/filter.ts';
import { deriveTable } from '@noemata/table/ops/derive.ts';
import { HeterogeneousColumnError } from '@noemata/table/build_inferred_column.ts';
import { evaluateCELColumn } from './evaluate_column.ts';
import {
  CELAggregateError,
  CELArityError,
  CELSyntaxError,
  CELTypeError,
  CELUnknownFunctionError,
  CELUnknownIdentifierError,
} from './cel_errors.ts';
import { compileCEL } from './compile.ts';

/**
 * Probe tests — deliberately pathological inputs to surface how the
 * CEL pipeline behaves at its boundaries. Each test asserts the
 * observed error or success behavior so changes that shift the
 * boundary become visible.
 *
 * These tests drive `evaluateCELColumn` (the sync CEL → Arrow
 * column bridge) and the Table ops, not Table ops with inline CEL —
 * Table ops are CEL-agnostic now.
 */

const num = (xs: unknown[]) => Table.fromArrays({ x: xs }, { types: { x: float64() } });
const str = (xs: unknown[]) => Table.fromArrays({ s: xs }, { types: { s: utf8() } });

/** Sync CEL eval helper for tests — compiles + evaluates against the table. */
function cel(table: Table, expression: string) {
  return evaluateCELColumn(compileCEL(expression), table);
}

/** Sync filter via CEL — evaluates and passes the boolean column to filter. */
function filterCEL(table: Table, expression: string): Table {
  return filterTable(table, cel(table, expression));
}

/** Sync derive via CEL — evaluates and splices the result column under `name`. */
function deriveCEL(table: Table, name: string, expression: string): Table {
  return deriveTable(table, {
    [name]: { column: cel(table, expression) },
  });
}

describe('CEL pipeline — edge cases', () => {
  describe('syntax errors', () => {
    test('malformed predicate throws CELSyntaxError', () => {
      const t = num([1, 2, 3]);
      expect(() => filterCEL(t, 'x >')).toThrow(CELSyntaxError);
    });

    test('malformed derive expression throws CELSyntaxError', () => {
      const t = num([1, 2, 3]);
      expect(() => deriveCEL(t, 'y', 'x +')).toThrow(CELSyntaxError);
    });

    test('empty expression string throws CELSyntaxError', () => {
      const t = num([1, 2]);
      expect(() => filterCEL(t, '')).toThrow(CELSyntaxError);
    });

    test('error carries the offending expression text', () => {
      const t = num([1]);
      try {
        filterCEL(t, 'x >');
      } catch (err) {
        expect(err).toBeInstanceOf(CELSyntaxError);
        expect((err as CELSyntaxError).expression).toBe('x >');
      }
    });
  });

  describe('unknown identifiers', () => {
    test('reference to a non-existent column throws CELUnknownIdentifierError', () => {
      const t = num([1, 2, 3]);
      expect(() => filterCEL(t, 'y > 1')).toThrow(CELUnknownIdentifierError);
    });

    test('derive expression referencing missing column throws CELUnknownIdentifierError', () => {
      const t = num([1, 2]);
      expect(() => deriveCEL(t, 'z', 'missing + 1')).toThrow(CELUnknownIdentifierError);
    });

    test('error carries the offending identifier name', () => {
      const t = num([1]);
      try {
        filterCEL(t, 'foo > 1');
      } catch (err) {
        expect(err).toBeInstanceOf(CELUnknownIdentifierError);
        expect((err as CELUnknownIdentifierError).identifier).toBe('foo');
      }
    });
  });

  describe('type conflicts', () => {
    test('string + number throws CELTypeError', () => {
      const t = Table.fromArrays({ x: [1], s: ['a'] }, { types: { x: float64(), s: utf8() } });
      expect(() => deriveCEL(t, 'y', 'x + s')).toThrow(CELTypeError);
    });

    test('comparing number with string throws CELTypeError', () => {
      const t = Table.fromArrays({ x: [1], s: ['a'] }, { types: { x: float64(), s: utf8() } });
      expect(() => filterCEL(t, 'x > s')).toThrow(CELTypeError);
    });

    test('equality between string and number throws CELTypeError', () => {
      const t = Table.fromArrays({ x: [1], s: ['a'] }, { types: { x: float64(), s: utf8() } });
      expect(() => filterCEL(t, 'x == s')).toThrow(CELTypeError);
    });

    test('unary minus on a string throws CELTypeError', () => {
      const t = str(['hello']);
      expect(() => deriveCEL(t, 'neg', '-s')).toThrow(CELTypeError);
    });
  });

  describe('null handling (Policy A)', () => {
    test('arithmetic with null operand returns null', () => {
      const t = Table.fromArrays({ x: [1, null, 3] }, { types: { x: float64() } });
      const out = deriveCEL(t, 'y', 'x + 10');
      expect([...out].map((r) => r.y)).toEqual([11, null, 13]);
    });

    test('comparison with null operand returns null (filter drops)', () => {
      const t = Table.fromArrays({ x: [1, null, 3] }, { types: { x: float64() } });
      const out = filterCEL(t, 'x > 0');
      expect([...out]).toEqual([{ x: 1 }, { x: 3 }]);
    });

    test('three-valued AND: false && null → false', () => {
      const t = Table.fromArrays(
        { x: [1, 1], y: [1, null] },
        { types: { x: float64(), y: float64() } },
      );
      const out = filterCEL(t, 'x > 0 && y > 0');
      expect([...out]).toEqual([{ x: 1, y: 1 }]);
    });

    test('coalesce fills nulls', () => {
      const t = Table.fromArrays({ x: [1, null, 3] }, { types: { x: float64() } });
      const out = deriveCEL(t, 'y', 'coalesce(x, 0)');
      expect([...out].map((r) => r.y)).toEqual([1, 0, 3]);
    });

    test('is_null distinguishes null cells', () => {
      const t = Table.fromArrays({ x: [1, null, 3] }, { types: { x: float64() } });
      const out = deriveCEL(t, 'is_missing', 'is_null(x)');
      expect([...out].map((r) => r.is_missing)).toEqual([false, true, false]);
    });

    test('ternary with null condition takes the else branch', () => {
      const t = Table.fromArrays({ x: [1, null] }, { types: { x: float64() } });
      const out = deriveCEL(t, 'y', 'x > 0 ? 1 : 0');
      expect([...out].map((r) => r.y)).toEqual([1n, 0n]);
    });
  });

  describe('member / index access', () => {
    test('null member access propagates null (does not throw)', () => {
      const t = num([1, 2, 3]);
      const out = filterCEL(t, 'is_null(x.foo)');
      expect([...out]).toEqual([{ x: 1 }, { x: 2 }, { x: 3 }]);
    });
  });

  describe('bigint / number mixing', () => {
    test('Int64 column + bigint literal: column type stays Int', () => {
      const t = Table.fromArrays({ x: [1n, 2n, 3n] }, { types: { x: int64() } });
      const out = deriveCEL(t, 'y', 'x + 10');
      const yField = out.fields().find((f) => f.name === 'y')!;
      expect(yField.type.typeId).toBe(int64().typeId);
      expect([...out].map((r) => r.y)).toEqual([11n, 12n, 13n]);
    });

    test('Float64 column + bigint literal coerces to number', () => {
      const t = num([1.5, 2.5]);
      const out = deriveCEL(t, 'y', 'x + 10');
      expect([...out].map((r) => r.y)).toEqual([11.5, 12.5]);
    });

    test('comparison across bigint/number coerces', () => {
      const t = Table.fromArrays({ x: [1n, 2n, 3n] }, { types: { x: int64() } });
      const out = filterCEL(t, 'x > 2');
      expect([...out].map((r) => r.x)).toEqual([3n]);
    });
  });

  describe('empty / boundary inputs', () => {
    test('filter on a zero-row table returns the same shape', () => {
      const t = num([]);
      const out = filterCEL(t, 'x > 0');
      expect(out.numRows).toBe(0);
      expect(out.names).toEqual(['x']);
    });

    test('derive on a zero-row table appends an empty column', () => {
      const t = num([]);
      const out = deriveCEL(t, 'y', 'x + 1');
      expect(out.numRows).toBe(0);
      expect(out.names).toEqual(['x', 'y']);
    });

    test('constant predicate `true` keeps every row', () => {
      const t = num([1, 2, 3]);
      const out = filterCEL(t, 'true');
      expect([...out]).toEqual([{ x: 1 }, { x: 2 }, { x: 3 }]);
    });

    test('constant predicate `false` drops every row', () => {
      const t = num([1, 2, 3]);
      const out = filterCEL(t, 'false');
      expect([...out]).toEqual([]);
    });
  });

  describe('heterogeneous results (Variant placeholder)', () => {
    test('if_else with int/string branches throws HeterogeneousColumnError at column build', () => {
      const t = Table.fromArrays(
        { x: [1, 2, 3], s: ['a', 'b', 'c'] },
        { types: { x: float64(), s: utf8() } },
      );
      expect(() => deriveCEL(t, 'y', 'if_else(x > 1, x, s)')).toThrow(HeterogeneousColumnError);
    });
  });

  describe('stdlib misuse', () => {
    test('coalesce with one argument throws CELArityError', () => {
      const t = num([1, 2]);
      expect(() => deriveCEL(t, 'y', 'coalesce(x)')).toThrow(CELArityError);
    });

    test('coalesce with three arguments throws CELArityError', () => {
      const t = num([1]);
      expect(() => deriveCEL(t, 'y', 'coalesce(x, 0, 1)')).toThrow(CELArityError);
    });

    test('is_null with no argument throws CELArityError', () => {
      const t = num([1]);
      expect(() => deriveCEL(t, 'y', 'is_null()')).toThrow(CELArityError);
    });

    test('unknown function name throws CELUnknownFunctionError', () => {
      const t = num([1]);
      expect(() => deriveCEL(t, 'y', 'fnord(x)')).toThrow(CELUnknownFunctionError);
    });

    test('size on a number throws CELTypeError', () => {
      const t = num([1, 2]);
      expect(() => deriveCEL(t, 'y', 'size(x)')).toThrow(CELTypeError);
    });
  });

  describe('aggregate misuse', () => {
    test('nested aggregate throws CELAggregateError', () => {
      const t = num([1, 2, 3]);
      expect(() => deriveCEL(t, 'y', 'mean(mean(x))')).toThrow(CELAggregateError);
    });

    test('aggregate nested inside an aggregate argument throws CELAggregateError', () => {
      const t = Table.fromArrays(
        { x: [1, 2], y: [3, 4] },
        { types: { x: float64(), y: float64() } },
      );
      expect(() => deriveCEL(t, 'z', 'mean(x + mean(y))')).toThrow(CELAggregateError);
    });

    test('aggregate with no argument throws CELArityError', () => {
      const t = num([1, 2]);
      expect(() => deriveCEL(t, 'y', 'mean()')).toThrow(CELArityError);
    });

    test('aggregate with two arguments throws CELArityError', () => {
      const t = Table.fromArrays({ x: [1], y: [2] }, { types: { x: float64(), y: float64() } });
      expect(() => deriveCEL(t, 'z', 'mean(x, y)')).toThrow(CELArityError);
    });

    test('aggregate over a missing column throws CELUnknownIdentifierError', () => {
      const t = num([1, 2, 3]);
      expect(() => deriveCEL(t, 'y', 'mean(missing)')).toThrow(CELUnknownIdentifierError);
    });

    test('aggregate over a statically non-numeric column throws CELTypeError', () => {
      const t = str(['a', 'b', 'c']);
      expect(() => deriveCEL(t, 'y', 'mean(s)')).toThrow(CELTypeError);
    });

    test('error carries the aggregate name', () => {
      const t = num([1]);
      try {
        deriveCEL(t, 'y', 'mean(mean(x))');
        throw new Error('expected CELAggregateError');
      } catch (err) {
        expect(err).toBeInstanceOf(CELAggregateError);
        expect((err as CELAggregateError).aggregateName).toBe('mean');
      }
    });
  });
});
