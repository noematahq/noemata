import {
  Column as ArrowColumn,
  columnFromArray,
  dictionary,
  field,
  tableFromColumns,
  tableFromIPC,
  utf8,
} from '@uwdata/flechette';
import { expect, it } from 'vitest';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';

/** One column whose batches were built separately, so each holds its own dictionary. */
function batchesWithOwnDictionaries(...batches: string[][]): ArrowColumn<unknown> {
  const columns = batches.map((values) => columnFromArray(values, dictionary(utf8())));
  return new ArrowColumn(
    columns.flatMap((column) => column.data),
    columns[0]!.type,
  );
}

it('writes batches that share one dictionary as they are', () => {
  const service = columnFromArray(['cart', 'checkout', 'cart'], dictionary(utf8()), {
    maxBatchRows: 2,
  });
  const decoded = tableFromIPC(encodeArrowIPC(tableFromColumns([['service', service]])));
  expect({
    batches: decoded.getChild('service').data.length,
    values: decoded.getChild('service').toArray(),
  }).toEqual({ batches: 2, values: ['cart', 'checkout', 'cart'] });
});

it('writes batches with different dictionaries as one batch, keeping the schema', () => {
  const service = batchesWithOwnDictionaries(['cart', 'checkout'], ['payment', 'cart']);
  const arrow = tableFromColumns([['service', service]]);
  arrow.schema.fields = [field('service', service.type, false)];
  const decoded = tableFromIPC(encodeArrowIPC(arrow));
  expect({
    batches: decoded.getChild('service').data.length,
    nullable: decoded.schema.fields[0]!.nullable,
    values: decoded.getChild('service').toArray(),
  }).toEqual({ batches: 1, nullable: false, values: ['cart', 'checkout', 'payment', 'cart'] });
});

it('writes dictionaries that share a value type, each with its own values', () => {
  // Rebuilding two columns from one field type gives both dictionaries that type.
  const type = dictionary(utf8());
  const a = columnFromArray(['cart', 'checkout'], type);
  const b = columnFromArray(['payment', 'email'], type);
  const decoded = tableFromIPC(
    encodeArrowIPC(
      tableFromColumns([
        ['a', a],
        ['b', b],
      ]),
    ),
  );
  expect({
    a: decoded.getChild('a').toArray(),
    b: decoded.getChild('b').toArray(),
  }).toEqual({ a: ['cart', 'checkout'], b: ['payment', 'email'] });
});

it('writes one dictionary shared by two fields as it is', () => {
  const service = columnFromArray(['cart', 'checkout'], dictionary(utf8()));
  const decoded = tableFromIPC(
    encodeArrowIPC(
      tableFromColumns([
        ['a', service],
        ['b', service],
      ]),
    ),
  );
  expect(decoded.toArray()).toEqual([
    { a: 'cart', b: 'cart' },
    { a: 'checkout', b: 'checkout' },
  ]);
});
