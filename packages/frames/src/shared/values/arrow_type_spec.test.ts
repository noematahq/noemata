import { Type } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import {
  arrowTypeSpecSchema,
  toArrowDataType,
  toArrowField,
} from '@noemata/frames-schema/values/arrow_type_spec.ts';

describe('Arrow type specifications', () => {
  test('builds explicit primitive types', () => {
    const type = toArrowDataType('int32');
    expect(type).toMatchObject({ typeId: Type.Int, bitWidth: 32, signed: true });
  });

  test('builds nested fields and preserves authored nullability', () => {
    const type = toArrowDataType({
      struct: {
        foo: {
          type: {
            list: {
              type: { utf8: { nullable: true } },
            },
          },
          nullable: false,
        },
      },
    });
    expect(type).toMatchObject({
      typeId: Type.Struct,
      children: [
        {
          name: 'foo',
          nullable: false,
          type: {
            typeId: Type.List,
            children: [{ name: 'item', nullable: true, type: { typeId: Type.Utf8 } }],
          },
        },
      ],
    });
  });

  test('applies configured nullability to a field shorthand', () => {
    expect(toArrowField('name', { utf8: { nullable: false } })).toMatchObject({
      name: 'name',
      nullable: false,
      type: { typeId: Type.Utf8 },
    });
  });

  test('validates the authored type vocabulary recursively', () => {
    const validator = blocksDocument.toValidator({ root: arrowTypeSpecSchema });
    const results = [
      'int32',
      { struct: { foo: 'utf8', values: { type: { list: { type: 'float64' } } } } },
      { timestamp: { unit: 'microsecond', timezone: 'UTC' } },
      { decimal128: { precision: 18, scale: 2 } },
      'int',
      { timestamp: { unit: 'minute' } },
      { unknown: {} },
      'utf8_view',
      { list_view: { type: 'utf8' } },
      { decimal32: { precision: 10, scale: 2 } },
      { decimal128: { precision: 18, scale: -2 } },
    ].map((value) => validator.validate(value).valid);
    expect(results).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
