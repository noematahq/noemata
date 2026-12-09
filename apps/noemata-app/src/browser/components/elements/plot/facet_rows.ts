import { stepsToPx } from '@noemata/frames/shared/blocks/nodes/blocks/steps.ts';
import type { PlotFacetAxisScaleOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { VerticalMargins } from './plot_margins.ts';

/**
 * The chart height an authored `fy.row_height` implies for `rows` facet rows:
 * Returns the chart height from the row count, row height, and vertical margins.
 * Returns `undefined` when `row_height` is unset or there are no rows.
 */
export function facetRowsHeight(
  rows: number,
  fy: PlotFacetAxisScaleOptions | undefined,
  margins: VerticalMargins,
): number | undefined {
  if (fy?.row_height === undefined || rows === 0) {
    return undefined;
  }
  return rows * stepsToPx(fy.row_height) + margins.top + margins.bottom;
}
