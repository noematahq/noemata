import { describe, expect, test } from 'vitest';
import { paginationLabel } from './pagination_label.ts';

describe('paginationLabel', () => {
  test.each([
    ['a middle page', { page: 2, pageSize: 10, rowCount: 10, total: null }, '21–30'],
    [
      'a partial last page with a total',
      { page: 5, pageSize: 10, rowCount: 3, total: 53 },
      '51–53 of 53',
    ],
    ['a one-row page', { page: 2, pageSize: 1, rowCount: 1, total: 12 }, '3 of 12'],
    ['an empty result with a total', { page: 0, pageSize: 10, rowCount: 0, total: 0 }, '0 of 0'],
    ['an empty result without a total', { page: 0, pageSize: 10, rowCount: 0, total: null }, '0'],
    ['thousands', { page: 120, pageSize: 10, rowCount: 10, total: 4321 }, '1,201–1,210 of 4,321'],
  ])('%s', (_label, props, expected) => {
    expect(paginationLabel(props)).toBe(expected);
  });
});
