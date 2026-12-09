import { expect, it } from 'vitest';
import { QUERY_PARAMETER_BATCH_BYTES, batchQueryParameters } from './query_parameter_batches.ts';
import {
  HTTP_MAX_FIELD_VALUE_SIZE,
  largestArrayParameterBytes,
} from './testing/array_parameter_bytes.ts';

it('returns the items and named array parameters of each batch', () => {
  const half = 'a'.repeat(QUERY_PARAMETER_BATCH_BYTES / 2 - 9);
  const items = [
    { name: 'a', key: half, value: '1' },
    { name: 'b', key: half, value: '2' },
    { name: 'c', key: 'c', value: half },
    { name: 'd', key: 'd', value: `${half}!` },
    { name: 'oversized', key: half + half + half, value: '5' },
    { name: 'e', key: 'e', value: '6' },
  ];

  const batches = batchQueryParameters(items, (item) => ({ keys: item.key, values: item.value }));

  expect(
    batches.map((batch) => ({
      items: batch.items.map((item) => item.name),
      keys: batch.parameters.keys.length,
      values: batch.parameters.values.join(',').length < QUERY_PARAMETER_BATCH_BYTES,
    })),
  ).toEqual([
    { items: ['a', 'b'], keys: 2, values: true },
    { items: ['c'], keys: 1, values: true },
    { items: ['d'], keys: 1, values: true },
    { items: ['oversized'], keys: 1, values: true },
    { items: ['e'], keys: 1, values: true },
  ]);
  expect(batchQueryParameters([], () => ({ keys: '' }))).toEqual([]);
});

it('keeps escaped, non-ASCII, and nested elements below the server limit', () => {
  const values = ["it's", 'a\\b', 'tab\there', 'é✨', '.shared/workflows/@pack/rule/schedule.json'];
  const items = Array.from({ length: 20000 }, (unused, index) => values[index % values.length]!);

  const batches = batchQueryParameters(items, (value) => ({ flat: value, nested: [value, value] }));

  expect({
    items: batches.flatMap((batch) => batch.items).length,
    split: batches.length > 1,
    withinLimit: batches.every(
      (batch) => largestArrayParameterBytes(batch.parameters) <= HTTP_MAX_FIELD_VALUE_SIZE,
    ),
    // The size estimate is an upper bound, so a closed batch is nearly full.
    filled: batches
      .slice(0, -1)
      .every(
        (batch) => largestArrayParameterBytes(batch.parameters) > QUERY_PARAMETER_BATCH_BYTES * 0.9,
      ),
  }).toEqual({ items: 20000, split: true, withinLimit: true, filled: true });
});
