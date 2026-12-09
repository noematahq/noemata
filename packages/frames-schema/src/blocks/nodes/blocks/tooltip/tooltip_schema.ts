import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleSize } from '../constants.ts';
import { expressibleSizeSchema } from '../constants.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

interface BlockTooltipOwnProps {
  /** Plain-text explanation shown when the reader hovers or focuses the trigger. */
  content: ExpressibleString;
  /**
   * Size of the info icon drawn when there is no child, on the text size scale
   * so it matches the text beside it. Defaults to `md`.
   */
  size?: ExpressibleSize;
}

/**
 * Props for `@block/tooltip`: the `content` to disclose, plus an optional child
 * block that triggers it, authored inline (`"@block/badge": …`) or under
 * `block`. Without a child, an info icon is the trigger.
 */
export type BlockTooltipProps = BlockTooltipOwnProps | WithBlock<BlockTooltipOwnProps, Block>;

export type BlockTooltip = {
  '@block/tooltip': BlockTooltipProps;
};

const blockTooltipOwnFields = { content: expressibleStringSchema, size: expressibleSizeSchema };

const blockTooltipOwnPropsSchema = ts.exact<BlockTooltipOwnProps>()(
  blocksDocument.def(
    'BlockTooltipOwnProps',
    ts.object(blockTooltipOwnFields, { required: ['content'] }),
  ),
);

// The childless and wrapping forms compose separately: `withBlockSchema` requires
// a child variant, so a bare `{ content }` needs its own closed object.
const blockTooltipPropsSchema = ts.exact<BlockTooltipProps>()(
  blocksDocument.def(
    'BlockTooltipProps',
    ts.oneOf([
      ts.object(blockTooltipOwnFields, { required: ['content'], additionalProperties: false }),
      withBlockSchema(
        'BlockTooltipWithBlock',
        blockTooltipOwnPropsSchema,
        ts.lazy(() => blockSchema),
      ),
    ]),
  ),
);

export const blockTooltipSchema = ts.exact<BlockTooltip>()(
  blocksDocument.def(
    'BlockTooltip',
    ts.robject({
      '@block/tooltip': blockTooltipPropsSchema,
    }),
  ),
);
