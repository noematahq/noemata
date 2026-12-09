import type {
  Columns,
  Height,
  Rows,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { stepCount } from '@noemata/frames/shared/blocks/nodes/blocks/steps.ts';
import { stepsLength } from './steps.ts';

type Axis = 'width' | 'height';

/**
 * Returns Chakra style props for one axis from its authored dimension.
 */
function axisStyles(axis: Axis, value: Width | Height | undefined): Record<string, unknown> {
  if (value === undefined || value === 'auto') {
    return {};
  }
  if (value === 'fill') {
    return { flex: '1', [axis === 'width' ? 'minWidth' : 'minHeight']: 0 };
  }
  return { [axis]: stepsLength(stepCount(value)) };
}

/** Returns Chakra style props for the given maximum width and height. */
export function maxDimensionStyles(
  maxWidth: Columns | undefined,
  maxHeight: Rows | undefined,
): Record<string, unknown> {
  return {
    ...(maxWidth !== undefined && { maxWidth: stepsLength(stepCount(maxWidth)) }),
    ...(maxHeight !== undefined && { maxHeight: stepsLength(stepCount(maxHeight)) }),
  };
}

/** Returns Chakra style props for the given width and height. */
export function dimensionStyles(
  width: Width | undefined,
  height: Height | undefined,
): Record<string, unknown> {
  return { ...axisStyles('width', width), ...axisStyles('height', height) };
}
