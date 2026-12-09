import { Type } from '@uwdata/flechette';
import { expect, test } from 'vitest';
import { evaluateTableFactory, serializeTable } from '../table_factory_expression_test_util.ts';

test('@expr/from_columns builds explicit nested types', async () => {
  const table = await evaluateTableFactory({
    '@expr/from_columns': {
      foo: { type: 'int32', values: [1] },
      bar: {
        type: {
          struct: {
            foo: { type: { list: { type: { utf8: { nullable: true } } } } },
          },
        },
        values: [{ foo: ['bar', null] }],
      },
    },
  });
  expect(serializeTable(table)).toEqual([{ foo: 1, bar: { foo: ['bar', null] } }]);
  expect(table.toArrow().schema.fields[0].type).toMatchObject({
    typeId: Type.Int,
    bitWidth: 32,
  });
});
