import { describe, expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { evaluatedKindEntrySchema } from './resource_entry_fields.ts';

const validator = createValidatorFromSchema(evaluatedKindEntrySchema);
const valid = (value: unknown) => validator.validate(value).errors.length === 0;

describe('evaluatedKindEntrySchema', () => {
  it('accepts literal entries of each kind', () => {
    expect([
      valid({ column: { table: 'spans', expression: 'ServiceName', index: 'set' } }),
      valid({ projection: { table: 'spans', order_by: ['ServiceName'] } }),
      valid({
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName', { as: { Route: "SpanAttributes['http.route']" } }],
          measures: ['count'],
          variants: { '1m': { grain: '1m', retention: '30d' } },
        },
      }),
    ]).toEqual([true, true, true]);
  });

  it('applies the field constraints of the resources-file schema', () => {
    expect([
      valid({ column: { table: 'spans#x', expression: 'ServiceName' } }),
      valid({ column: { table: 'spans', expression: '' } }),
      valid({ projection: { table: 'spans', order_by: [] } }),
      valid({ rollup: { from: 'spans', dimensions: [], measures: ['count'], variants: {} } }),
      valid({
        rollup: { from: 'spans', dimensions: [], measures: [], variants: { a: { grain: '1m' } } },
      }),
      valid({
        rollup: {
          from: 'spans',
          dimensions: [],
          measures: ['n'],
          variants: { a: { grain: 'soon' } },
        },
      }),
    ]).toEqual([false, false, false, false, false, false]);
  });

  it('rejects a resource expression in a field', () => {
    expect(
      valid({ column: { table: { '@expr/param': 'table' }, expression: 'ServiceName' } }),
    ).toBe(false);
  });
});
