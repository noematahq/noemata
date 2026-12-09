import { describe, expect, test } from 'vitest';
import type { DataType } from '@uwdata/flechette';
import { bool, float64, int64, Type, utf8 } from '@uwdata/flechette';
import { compileCEL } from './compile.ts';
import { resolveOutputType } from './resolve_output_type.ts';
import type { CELSchema } from './schema.ts';
import { DYN, isDyn, type CELType } from './types.ts';

const schema = (
  columns: CELSchema['columns'],
  contextVars?: CELSchema['contextVars'],
): CELSchema => ({
  columns,
  contextVars,
});

/** Resolve and assert a concrete Arrow type (for the `.typeId` assertions). */
const resolve = (expr: string, s: CELSchema): DataType => {
  const type = resolveOutputType(compileCEL(expr).ast, s);
  if (isDyn(type)) {
    throw new Error(`expected a concrete type, got DYN for \`${expr}\``);
  }
  return type;
};

/** Resolve as a CELType (for the dynamic-type assertions). */
const resolveType = (expr: string, s: CELSchema): CELType =>
  resolveOutputType(compileCEL(expr).ast, s);

describe('resolveOutputType', () => {
  test('numeric literal → Float64', () => {
    expect(resolve('1.5', schema({})).typeId).toBe(Type.Float);
  });

  test('integer literal: stays Int through promote(coalesce)', () => {
    expect(resolve('coalesce(x, 0)', schema({ x: int64() })).typeId).toBe(Type.Int);
  });

  test('string literal → Utf8', () => {
    expect(resolve('"hi"', schema({})).typeId).toBe(Type.Utf8);
  });

  test('boolean literal → Bool', () => {
    expect(resolve('true', schema({})).typeId).toBe(Type.Bool);
  });

  test('schema column id resolves to declared type', () => {
    const t = resolve('x', schema({ x: int64() }));
    expect(t.typeId).toBe(Type.Int);
  });

  test('context var id resolves when not in columns', () => {
    const t = resolve('p', schema({}, { p: utf8() }));
    expect(t.typeId).toBe(Type.Utf8);
  });

  test('unknown id → Null sentinel', () => {
    expect(resolve('zzz', schema({})).typeId).toBe(Type.Null);
  });

  test('comparison always returns Bool', () => {
    expect(resolve('x > 1', schema({ x: float64() })).typeId).toBe(Type.Bool);
    expect(resolve('x == y', schema({ x: int64(), y: int64() })).typeId).toBe(Type.Bool);
  });

  test('logical / not / in always Bool', () => {
    expect(resolve('x && y', schema({ x: bool(), y: bool() })).typeId).toBe(Type.Bool);
    expect(resolve('!x', schema({ x: bool() })).typeId).toBe(Type.Bool);
  });

  test('arithmetic: Int + Float → Float', () => {
    expect(resolve('x + 1.0', schema({ x: int64() })).typeId).toBe(Type.Float);
  });

  test('arithmetic: Int + Int → Int', () => {
    expect(resolve('x + y', schema({ x: int64(), y: int64() })).typeId).toBe(Type.Int);
  });

  test('ternary picks promoted branch type', () => {
    expect(resolve('x > 0 ? 1 : 2.5', schema({ x: float64() })).typeId).toBe(Type.Float);
  });

  test('coalesce promotes both arms', () => {
    expect(resolve('coalesce(x, 0)', schema({ x: int64() })).typeId).toBe(Type.Int);
    expect(resolve('coalesce(x, 0.0)', schema({ x: int64() })).typeId).toBe(Type.Float);
  });

  test('if_else promotes the two value branches', () => {
    expect(resolve('if_else(x > 0, 1.0, 2.0)', schema({ x: float64() })).typeId).toBe(Type.Float);
  });

  test('unknown stdlib call → Null sentinel (defers to runtime)', () => {
    expect(resolve('size(s)', schema({ s: utf8() })).typeId).toBe(Type.Null);
  });

  test('unary minus preserves operand type', () => {
    expect(resolve('-x', schema({ x: float64() })).typeId).toBe(Type.Float);
  });

  test('genuinely heterogeneous branches collapse to Null', () => {
    expect(resolve('if_else(x > 0, s, x)', schema({ x: float64(), s: utf8() })).typeId).toBe(
      Type.Null,
    );
  });

  test('mean over a Float column → Float', () => {
    expect(resolve('mean(x)', schema({ x: float64() })).typeId).toBe(Type.Float);
  });

  test('mean over an Int column → Float (output type is the aggregator’s, not the input’s)', () => {
    expect(resolve('mean(x)', schema({ x: int64() })).typeId).toBe(Type.Float);
  });

  test('literal minus aggregate promotes Int + Float → Float', () => {
    expect(resolve('3 - mean(x)', schema({ x: int64() })).typeId).toBe(Type.Float);
  });

  test('aggregate plus aggregate → Float', () => {
    expect(resolve('mean(x) + mean(y)', schema({ x: float64(), y: float64() })).typeId).toBe(
      Type.Float,
    );
  });

  describe('dynamic types', () => {
    test('json() call → DYN', () => {
      expect(isDyn(resolveType('json(s)', schema({ s: utf8() })))).toBe(true);
    });

    test('member access → DYN', () => {
      expect(isDyn(resolveType('json(s).a', schema({ s: utf8() })))).toBe(true);
    });

    test('index access → DYN', () => {
      expect(isDyn(resolveType('json(s)["a"]', schema({ s: utf8() })))).toBe(true);
    });

    test('map / list literals → DYN', () => {
      expect(isDyn(resolveType("{ 'a': 1 }", schema({})))).toBe(true);
      expect(isDyn(resolveType('[1, 2]', schema({})))).toBe(true);
    });

    test('a column typed DYN (a codec column) resolves to DYN', () => {
      expect(isDyn(resolveType('jc', schema({ jc: DYN })))).toBe(true);
    });

    test('a dynamic arm keeps coalesce/if_else dynamic (defers to runtime, not the concrete sibling)', () => {
      expect(isDyn(resolveType('coalesce(json(s).a, 0)', schema({ s: utf8() })))).toBe(true);
      expect(isDyn(resolveType('if_else(s == "x", json(s).a, 0)', schema({ s: utf8() })))).toBe(
        true,
      );
    });

    test('two dynamic branches stay DYN', () => {
      expect(isDyn(resolveType('if_else(s == "x", json(s), json(s))', schema({ s: utf8() })))).toBe(
        true,
      );
    });
  });
});
