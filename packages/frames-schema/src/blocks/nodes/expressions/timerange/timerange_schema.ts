import { ts } from '@noemata/tinyschema';
import type { TimeBound, TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { comparisonOffsetSchema, timeBoundSchema } from '@noemata/std/timerange/timerange_types.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/timerange`.
 *
 * Produces a `RelativeTimerange` computed from "now".
 */
export type ExprTimerangeInput = {
  from: TimeBound;
  to?: TimeBound;
  label?: string;
  /**
   * Offset of the comparison window that `previous_period` shifts read,
   * negative for an earlier window (`{ "value": -1, "unit": "weeks" }`).
   * Omitted → no comparison.
   */
  comparison?: TimeInterval;
};

export type ExprTimerange = {
  '@expr/timerange': ExprTimerangeInput;
};

export const exprTimerangeInputSchema = ts.exact<ExprTimerangeInput>()(
  blocksDocument.def(
    'ExprTimerangeInput',
    ts.object(
      {
        from: timeBoundSchema,
        to: timeBoundSchema,
        label: ts.string(),
        comparison: comparisonOffsetSchema,
      },
      { required: ['from'], additionalProperties: false },
    ),
  ),
);

export const exprTimerangeSchema = ts.exact<ExprTimerange>()(
  blocksDocument.def(
    'ExprTimerange',
    ts.robject({
      '@expr/timerange': exprTimerangeInputSchema,
    }),
  ),
);
