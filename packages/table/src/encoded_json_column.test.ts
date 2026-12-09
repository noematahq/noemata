import { columnFromArray, tableFromColumns, tableFromIPC, utf8 } from '@uwdata/flechette';
import type { Column as ArrowColumn } from '@uwdata/flechette';
import { expect, test } from 'vitest';
import { encodeArrowIPC } from './arrow_ipc.ts';
import { EncodedJson } from './encoded_json.ts';
import { encodedJsonColumn } from './encoded_json_column.ts';
import { Table } from './table.ts';

function layout(column: ArrowColumn<unknown>) {
  return column.data.map((batch) => ({
    batch: batch.constructor.name,
    length: batch.length,
    nullCount: batch.nullCount,
    validity: [...(batch.validity ?? [])],
    offsets: [...(batch.offsets ?? [])],
    values: [...((batch.values as Uint8Array | undefined) ?? [])],
  }));
}

const VALUES = [new EncodedJson({ a: 'ü' }), null, new EncodedJson([1, 2]), undefined];

test('builds the column that columnFromArray builds from the texts', () => {
  const texts = VALUES.map((value) => (value == null ? null : value.text));
  const expected = columnFromArray(texts, utf8());
  const column = encodedJsonColumn(VALUES, {})!;
  expect({ layout: layout(column), values: column.toArray() }).toEqual({
    layout: layout(expected),
    values: ['{"a":"ü"}', null, '[1,2]', null],
  });
});

test('builds columns without nulls and without rows like columnFromArray', () => {
  const values = [new EncodedJson('x'), new EncodedJson({})];
  expect([layout(encodedJsonColumn(values, {})!), layout(encodedJsonColumn([], {})!)]).toEqual([
    layout(columnFromArray(['"x"', '{}'], utf8())),
    layout(columnFromArray([], utf8())),
  ]);
});

test('round-trips through Arrow IPC', () => {
  const table = tableFromColumns({ value: encodedJsonColumn(VALUES, {})! });
  expect(tableFromIPC(encodeArrowIPC(table)).getChild('value').toArray()).toEqual([
    '{"a":"ü"}',
    null,
    '[1,2]',
    null,
  ]);
});

test('returns null for a plain value or a batch size limit', () => {
  expect([
    encodedJsonColumn([new EncodedJson(1), { a: 1 }], {}),
    encodedJsonColumn([new EncodedJson(1)], { maxBatchRows: 1 }),
  ]).toEqual([null, null]);
});

test('a json column of encoded values decodes every value', () => {
  const table = Table.fromArrays({ value: VALUES }, { columnMeta: { value: { codec: 'json' } } });
  expect([...table].map((row) => row.value)).toEqual([{ a: 'ü' }, null, [1, 2], null]);
});
