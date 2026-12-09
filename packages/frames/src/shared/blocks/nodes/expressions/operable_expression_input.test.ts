import { describe, expect, test } from 'vitest';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  normalizeOperableExpressionInput,
  operableExpressionInputSchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';

const literalExpr: Expression = { '@expr/literal': 1 };

describe('normalizeOperableExpressionInput', () => {
  test('collapses the tuple form to { from, props }', () => {
    const normalized = normalizeOperableExpressionInput<{ where: string }>([
      literalExpr,
      { where: 'x > 0' },
    ]);
    expect(normalized).toEqual({ from: literalExpr, props: { where: 'x > 0' } });
  });

  test('collapses the object form to { from, props }', () => {
    const normalized = normalizeOperableExpressionInput<{ where: string }>({
      from: literalExpr,
      where: 'x > 0',
    });
    expect(normalized).toEqual({ from: literalExpr, props: { where: 'x > 0' } });
  });

  test('omits the from key from props in the object form', () => {
    const normalized = normalizeOperableExpressionInput<{ a: number; b: string }>({
      from: literalExpr,
      a: 1,
      b: 'two',
    });
    expect(normalized.props).toEqual({ a: 1, b: 'two' });
    expect('from' in normalized.props).toBe(false);
  });
});

describe('operableExpressionInputSchema', () => {
  const propsSchema = ts.robject({ where: ts.string() });
  const schema = ts.def('Test', operableExpressionInputSchema(propsSchema));
  const validator = createValidatorFromSchema(schema, { $id: 'Test' });
  const isValid = (value: unknown) => validator.validate(value).valid;

  test('accepts the tuple form', () => {
    expect(isValid([literalExpr, { where: 'x > 0' }])).toBe(true);
  });

  test('accepts the object form', () => {
    expect(isValid({ from: literalExpr, where: 'x > 0' })).toBe(true);
  });

  test('rejects the object form when from is missing', () => {
    expect(isValid({ where: 'x > 0' })).toBe(false);
  });
});
