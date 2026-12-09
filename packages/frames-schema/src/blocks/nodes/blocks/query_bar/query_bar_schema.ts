import { ts } from '@noemata/tinyschema';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleTimerangeSchema,
  type BlockTimerangeInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/timerange/timerange_schema.ts';
import type { BlockFilterBarInput } from '@noemata/frames-schema/blocks/nodes/blocks/filter_bar/filter_bar_schema.ts';
import { filterBarFilterSchema } from '@noemata/frames-schema/blocks/nodes/blocks/filter_bar/filter_bar_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Props for `@block/query_bar`.
 *
 * Composes `@block/filter_bar` + `@block/timerange`; the `timerange`
 * binding and `comparison` are forwarded to the timerange picker (an
 * omitted `timerange` → the shared `_timerange` slot), and `filters` / `placeholder` are forwarded to
 * the filter bar. The filter side lives in FilterContext entirely —
 * filters edited in the bar propagate through the surrounding
 * `@block/filter_context` (or up to the frame root) automatically.
 */
export type BlockQueryBarInput = {
  timerange?: Expressible<Timerange>;
  /** Shows the comparison dropdown; see `@block/timerange`. */
  comparison?: BlockTimerangeInput['comparison'];
  placeholder?: BlockFilterBarInput['placeholder'];
  /** Predefined filters forwarded to the filter bar's seed list. */
  filters?: BlockFilterBarInput['filters'];
};

const blockQueryBarInputSchema = ts.exact<BlockQueryBarInput>()(
  blocksDocument.def(
    'BlockQueryBarInput',
    ts.object(
      {
        timerange: expressibleTimerangeSchema,
        comparison: ts.boolean(),
        placeholder: ts.string(),
        filters: ts.array(filterBarFilterSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

export type BlockQueryBar = {
  '@block/query_bar': BlockQueryBarInput;
};

export const blockQueryBarSchema = ts.exact<BlockQueryBar>()(
  blocksDocument.def(
    'BlockQueryBar',
    ts.robject({
      '@block/query_bar': blockQueryBarInputSchema,
    }),
  ),
);
