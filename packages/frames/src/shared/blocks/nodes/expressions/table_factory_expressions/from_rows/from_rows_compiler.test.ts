import { expect, test } from 'vitest';
import { evaluateTableFactory, serializeTable } from '../table_factory_expression_test_util.ts';

test('@expr/from_rows inserts null for missing fields', async () => {
  const table = await evaluateTableFactory({
    '@expr/from_rows': [{ name: 'Alice', age: 30 }, { name: 'Bob' }],
  });
  expect(serializeTable(table)).toEqual([
    { name: 'Alice', age: 30 },
    { name: 'Bob', age: null },
  ]);
});
