import { expect, test } from 'vitest';
import { EncodedJson } from './encoded_json.ts';
import { Table } from './table.ts';

test('a json column stores the text of an encoded value and decodes every value', () => {
  const encoded = new EncodedJson({ b: [1, 2], a: 'x' });
  const table = Table.fromArrays(
    { value: [encoded, { c: true }, null] },
    { columnMeta: { value: { codec: 'json' } } },
  );
  expect({
    physical: table.toArrow().getChild('value')?.toArray(),
    decoded: [...table].map((row) => row.value),
    serialized: JSON.stringify({ value: encoded }),
  }).toEqual({
    physical: ['{"b":[1,2],"a":"x"}', '{"c":true}', null],
    decoded: [{ b: [1, 2], a: 'x' }, { c: true }, null],
    serialized: '{"value":{"b":[1,2],"a":"x"}}',
  });
});
