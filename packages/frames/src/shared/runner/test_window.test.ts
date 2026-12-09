import { expect, test } from 'vitest';
import { capTimerange } from './test_window.ts';

test('keeps the end of a window wider than the cap', () => {
  expect([
    capTimerange({ start: 0, end: 3_600_000 }, 900_000),
    capTimerange({ start: 0, end: 600_000 }, 900_000),
  ]).toEqual([
    { start: 2_700_000, end: 3_600_000 },
    { start: 0, end: 600_000 },
  ]);
});
