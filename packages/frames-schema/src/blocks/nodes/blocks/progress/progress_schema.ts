import { ts } from '@noemata/tinyschema';
import type {
  ExpressibleNumber,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleNumberSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleBackgroundColor, Size } from '../constants.ts';
import { expressibleBackgroundColorSchema, sizeSchema } from '../constants.ts';

/** Props for `@block/progress`. */
export interface BlockProgressProps {
  /** Background color of the progress bar. */
  color?: ExpressibleBackgroundColor;
  /** Visual size of the progress bar. Not expressible. */
  size?: Size;
  /** Progress value as a fraction (0–1). */
  value: ExpressibleNumber;
  /**
   * Text rendered to the left of the bar, vertically aligned with it. Use it
   * for a leading label (a metric name, a start value) that reads as part of
   * the bar rather than a separate line.
   */
  prepend?: ExpressibleString;
  /**
   * Text rendered to the right of the bar, vertically aligned with it. Use it
   * for a trailing label (the current value, a ratio, an end value).
   */
  append?: ExpressibleString;
}

const blockProgressPropsSchema = ts.exact<BlockProgressProps>()(
  blocksDocument.def(
    'BlockProgressProps',
    ts.object(
      {
        color: expressibleBackgroundColorSchema,
        size: sizeSchema,
        value: expressibleNumberSchema,
        prepend: expressibleStringSchema,
        append: expressibleStringSchema,
      },
      { required: ['value'], additionalProperties: false },
    ),
  ),
);

export type BlockProgress = {
  '@block/progress': BlockProgressProps;
};

export const blockProgressSchema = ts.exact<BlockProgress>()(
  blocksDocument.def(
    'BlockProgress',
    ts.robject({
      '@block/progress': blockProgressPropsSchema,
    }),
  ),
);
