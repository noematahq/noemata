import { field, int64, struct } from '@uwdata/flechette';
import { expect, test } from 'vitest';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';

test('generated nested Int64 columns read their values as bigint', () => {
  const type = struct([field('value', int64())]);
  const column = columnFromArrayWithBigIntExtraction([{ value: 1n }], type);

  expect(column.at(0)).toEqual({ value: 1n });
});
