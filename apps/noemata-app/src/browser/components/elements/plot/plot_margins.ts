import type { AxisSides } from './axis_margins.ts';

/**
 * Margin for an outer tick label on a side without an axis.
 */
export const EDGE_TICK_MARGIN = 16;

/**
 * Top and bottom margin for the stroke on a compact plot.
 */
const COMPACT_STROKE_MARGIN = 1;

/** Margin above the frame for a vertical axis label and title. */
const VERTICAL_AXIS_TOP_MARGIN = 20;

/** Data-axis tick length and gap to its label. */
export const AXIS_TICK_SIZE = 4;
export const AXIS_TICK_PADDING = 4;

/** Gap between a facet axis and its labels. */
export const FACET_TICK_PADDING = 8;

/**
 * Margin for horizontal-axis tick labels and title.
 */
const HORIZONTAL_AXIS_MARGIN = 32;

/**
 * Distance from the frame to the baseline of a horizontal-axis title.
 */
export const AXIS_TITLE_OFFSET = HORIZONTAL_AXIS_MARGIN - 4;

export type VerticalMargins = { top: number; bottom: number };

/**
 * Returns the top and bottom margins passed to Plot.
 */
export function verticalMargins(compact: boolean, sides: AxisSides): VerticalMargins {
  if (compact) {
    return { top: COMPACT_STROKE_MARGIN, bottom: COMPACT_STROKE_MARGIN };
  }
  const verticalAxis = sides.yOnLeft || sides.yOnRight || sides.fyOnLeft || sides.fyOnRight;
  const topAxis = sides.xAtTop || sides.fxAtTop;
  const bottomAxis = sides.xAtBottom || sides.fxAtBottom;
  return {
    top: topAxis ? HORIZONTAL_AXIS_MARGIN : verticalAxis ? VERTICAL_AXIS_TOP_MARGIN : 0,
    bottom: bottomAxis ? HORIZONTAL_AXIS_MARGIN : verticalAxis ? EDGE_TICK_MARGIN : 0,
  };
}
