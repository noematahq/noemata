import { ts } from '@noemata/tinyschema';
import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import { blockSchema, type Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { withBlockSchema, type WithBlock } from '../with_block.ts';

/**
 * The block is a filter *boundary* and carries no props of its own — which
 * tables a filter applies to is derived where that filter is built, so the
 * input is just the child, inline or under `block`.
 */
export type BlockFilterContextInput = WithBlock<EmptyObject, Block>;

export type BlockFilterContext = {
  '@block/filter_context': BlockFilterContextInput;
};

export const blockFilterContextSchema = ts.exact<BlockFilterContext>()(
  blocksDocument.def(
    'BlockFilterContext',
    ts.robject({
      '@block/filter_context': withBlockSchema(
        'BlockFilterContextInput',
        ts.object({}),
        ts.lazy(() => blockSchema),
      ),
    }),
  ),
);
