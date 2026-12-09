import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleTimerange } from '@noemata/frames-schema/blocks/nodes/blocks/timerange/timerange_schema.ts';
import { expressibleTimerangeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/timerange/timerange_schema.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import { expressibleSpacingSchema } from '../constants.ts';
import type { ExpressibleSpacing } from '../constants.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/** Structured props for `@block/page`. */
type BlockPageProps = WithBlock<
  {
    /** Outer padding around the page. Defaults to `lg`. */
    padding?: ExpressibleSpacing;
    /** Optional page title. Rendered only when it resolves to a non-empty string. */
    title?: ExpressibleString;
    /**
     * Optional timerange binding injected as the body's `_timerange` context
     * slot. When set, the page seeds `_timerange` for its subtree (so
     * descendants and the auto-injected crosshair read it); omitted → the body
     * inherits the surrounding `_timerange` — normally the window the enclosing
     * frame seeded from its route's `settings.default_timerange`.
     */
    timerange?: ExpressibleTimerange;
  },
  Block
>;

export type BlockPageInput = BlockPageProps;

export type BlockPage = {
  '@block/page': BlockPageInput;
};

const blockPageOwnSchema: Schema<{
  padding?: ExpressibleSpacing;
  title?: ExpressibleString;
  timerange?: ExpressibleTimerange;
}> = ts.object({
  padding: expressibleSpacingSchema,
  title: expressibleStringSchema,
  timerange: expressibleTimerangeSchema,
});

/**
 * Schema for the bare `@block/page` input. Exported separately so
 * `FrameDefinition.page` can accept it directly (without the
 * `@block/page` wrapper) alongside the full {@link Block} union.
 */
export const blockPageInputSchema: Definition<BlockPageInput> = withBlockSchema(
  'BlockPageInput',
  blockPageOwnSchema,
  blockSchemaRef,
);

export const blockPageSchema: Definition<BlockPage> = ts.exact<BlockPage>()(
  blocksDocument.def(
    'BlockPage',
    ts.robject({
      '@block/page': blockPageInputSchema,
    }),
  ),
);
