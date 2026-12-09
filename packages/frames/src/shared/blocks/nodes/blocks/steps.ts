import type { Columns, Rows } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** Pixel size of one layout step. */
export const STEP_PX = 4;

/** The whole number in a row or column count (`'24r'` is 24). */
export function stepCount(value: Rows | Columns): number {
  return Number.parseInt(value, 10);
}

/** The pixel size of a row or column count: `'24r'` is 96. */
export function stepsToPx(value: Rows | Columns): number {
  return stepCount(value) * STEP_PX;
}
