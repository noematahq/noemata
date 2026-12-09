import { describe, expect, test } from 'vitest';
import { facetRowsHeight } from './facet_rows.ts';
import { verticalMargins } from './plot_margins.ts';

const MARGINS = { top: 20, bottom: 32 };

describe('facetRowsHeight', () => {
  test('sizes the chart from the rows plus the vertical margins', () => {
    expect(facetRowsHeight(2, { row_height: '10r' }, MARGINS)).toBe(2 * 40 + 52);
  });

  test('stays a multiple of the 4px row unit for a chart with axes', () => {
    const margins = verticalMargins(false, {
      yOnLeft: true,
      yOnRight: false,
      xAtTop: false,
      xAtBottom: true,
      fxAtTop: false,
      fxAtBottom: false,
      fyOnLeft: false,
      fyOnRight: false,
    });

    expect(facetRowsHeight(3, { row_height: '12r' }, margins)! % 4).toBe(0);
  });

  test('is undefined without a row height or without rows', () => {
    expect(facetRowsHeight(2, {}, MARGINS)).toBeUndefined();
    expect(facetRowsHeight(2, undefined, MARGINS)).toBeUndefined();
    expect(facetRowsHeight(0, { row_height: '10r' }, MARGINS)).toBeUndefined();
  });
});
