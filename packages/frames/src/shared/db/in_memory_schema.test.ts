import { expect, it } from 'vitest';
import { int32, uint64, float32 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

it('preserves integer signedness and width, float width, and schema nullability', () => {
  const table = Table.fromArrays(
    { signed: [-1], wide: [1n], fractional: [1.5] },
    { types: { signed: int32(), wide: uint64(), fractional: float32() } },
  );
  const schema = inMemorySchemas(new Map([['t', table]])).get('t')!;
  expect(Object.fromEntries(schema.scalar_types)).toEqual({
    signed: { value: { integer: { bits: 32, signed: true } }, nullable: true },
    wide: { value: { integer: { bits: 64, signed: false } }, nullable: true },
    fractional: { value: { float: { bits: 32 } }, nullable: true },
  });
});
