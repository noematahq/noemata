import { describe, expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { exprTimerangeInputSchema } from './timerange_schema.ts';

describe('exprTimerangeInputSchema', () => {
  test('accepts a nonzero whole comparison offset and rejects zero', () => {
    const validator = createValidatorFromSchema(exprTimerangeInputSchema);
    const valid = (value: number) =>
      validator.validate({ from: 'now-1h', comparison: { value, unit: 'days' } }).valid;
    expect({ earlier: valid(-1), later: valid(2), zero: valid(0), fraction: valid(-0.5) }).toEqual({
      earlier: true,
      later: true,
      zero: false,
      fraction: false,
    });
  });
});
