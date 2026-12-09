import { ts, type Definition } from '@noemata/tinyschema';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxSizeProps } from '../layout_options.ts';
import { boxSizeSchemaFields } from '../layout_options.ts';

export type ExpressibleTimerange = Expressible<Timerange>;

// The literal branch is a resolved `Timerange` object; like the other
// complex-value expressibles it validates structurally via `ts.any()`.
export const expressibleTimerangeSchema: Definition<ExpressibleTimerange> = asExpressibleSchema(
  'ExpressibleTimerange',
  ts.any(),
);

export type BlockTimerangeInput = BoxSizeProps & {
  /** Bindable timerange. Omitted → the shared `_timerange` slot. */
  timerange?: Expressible<Timerange>;
  /**
   * Shows a dropdown that selects the timerange's comparison offset, which
   * `previous_period` shifts read. Omitted → no dropdown.
   */
  comparison?: boolean;
};

const blockTimerangeInputSchema = ts.exact<BlockTimerangeInput>()(
  blocksDocument.def(
    'BlockTimerangeInput',
    ts.object(
      {
        ...boxSizeSchemaFields,
        timerange: expressibleTimerangeSchema,
        comparison: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);

export type BlockTimerange = {
  '@block/timerange': BlockTimerangeInput;
};

export const blockTimerangeSchema = ts.exact<BlockTimerange>()(
  blocksDocument.def(
    'BlockTimerange',
    ts.robject({
      '@block/timerange': blockTimerangeInputSchema,
    }),
  ),
);
