import { field, int64, struct } from '@uwdata/flechette';
import { expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { withConstantColumn } from '@noemata/table/with_constant_column.ts';

test('preserves bigint constants at scalar and nested Int64 types', () => {
  const source = Table.fromArrays({ row: [1, 2] });
  const scalar = withConstantColumn(source, 'value', 9007199254740993n);
  const nested = withConstantColumn(
    scalar,
    'pair',
    { foreground: 9007199254740995n, background: 9007199254740997n },
    struct([field('foreground', int64()), field('background', int64())]),
  );
  const numeric = withConstantColumn(nested, 'numeric', 7, int64());

  expect(numeric.toRecords()).toEqual([
    {
      row: 1,
      value: 9007199254740993n,
      pair: { foreground: 9007199254740995n, background: 9007199254740997n },
      numeric: 7n,
    },
    {
      row: 2,
      value: 9007199254740993n,
      pair: { foreground: 9007199254740995n, background: 9007199254740997n },
      numeric: 7n,
    },
  ]);
});
