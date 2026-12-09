import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

export interface BlockLazyOwnProps {
  /**
   * Rendered in place of the child until it mounts. Omitted leaves the slot
   * empty, which collapses to zero height — supply a placeholder that matches
   * the child's size to keep the scroll position stable as it mounts.
   */
  placeholder?: Block;
}

/**
 * Props for `@block/lazy`. The deferred block is supplied via `WithBlock` —
 * either inlined as `'@block/...'` or via the `block` property.
 *
 * @example
 * ```json
 * {
 *   "@block/lazy": {
 *     "placeholder": { "@block/text": "Loading…" },
 *     "@block/table": { "query": { "@expr/query": "SELECT * FROM requests" } }
 *   }
 * }
 * ```
 */
type BlockLazyProps = WithBlock<BlockLazyOwnProps, Block>;

export type BlockLazyInput = BlockLazyProps;

export type BlockLazy = {
  '@block/lazy': BlockLazyInput;
};

const blockLazyOwnPropsSchema: Schema<BlockLazyOwnProps> = ts.object({
  placeholder: ts.lazy(() => blockSchema),
});

export const blockLazySchema = ts.exact<BlockLazy>()(
  blocksDocument.def(
    'BlockLazy',
    ts.robject({
      '@block/lazy': withBlockSchema(
        'BlockLazyInput',
        blockLazyOwnPropsSchema,
        ts.lazy(() => blockSchema),
      ),
    }),
  ),
);
