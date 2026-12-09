import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import type { Expression } from '../../expressions/index.ts';
import { expressionSchema } from '../../expressions/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';
import type { BlockTextInput } from '../text/text_schema.ts';
import { blockTextInputSchema } from '../text/text_schema.ts';
import type { ExpressibleSize } from '../constants.ts';
import { expressibleSizeSchema } from '../constants.ts';

export interface BlockDrawerOwnProps {
  /** Heading of the drawer: the input of `@block/text`, in semibold `lg` text unless it sets its own style. */
  title: BlockTextInput;
  /** Line under the title: the input of `@block/text`, in muted text unless it sets its own color. */
  description?: BlockTextInput;
  size?: ExpressibleSize;
}

/**
 * Props for `@block/drawer` (without the subject slot). The body
 * block is supplied via `WithBlock` — either inlined as
 * `'@block/...'` or via the `block` property. When closed, the body
 * subtree is not reduced.
 */
type BlockDrawerProps = WithBlock<BlockDrawerOwnProps, Block>;

/**
 * Full form of `@block/drawer`. The first tuple slot is an
 * `Expression` that must compile to a `BehaviorSubject<boolean>`
 * (e.g. via `@expr/raw(subject)`). The drawer reads this subject
 * for its open state and writes `false` on close.
 */
export type BlockDrawer = {
  '@block/drawer': [Expression, BlockDrawerProps];
};

/**
 * Triggerable form of `@block/drawer`. The subject slot is omitted
 * — an activator (e.g. `@block/button`'s `click` slot) prepends an
 * `Expression` when constructing the full block.
 */
export type BlockDrawerTriggerable = {
  '@block/drawer': BlockDrawerProps;
};

const blockDrawerOwnPropsSchema: Schema<BlockDrawerOwnProps> = ts.object(
  {
    title: blockTextInputSchema,
    description: blockTextInputSchema,
    size: expressibleSizeSchema,
  },
  { required: ['title'] },
);

const blockDrawerPropsSchema: Schema<BlockDrawerProps> = withBlockSchema(
  'BlockDrawerProps',
  blockDrawerOwnPropsSchema,
  blockSchemaRef,
);

const blockDrawerInputSchema = ts.exact<[Expression, BlockDrawerProps]>()(
  blocksDocument.def(
    'BlockDrawerInput',
    ts.tuple([ts.lazy(() => expressionSchema), blockDrawerPropsSchema]),
  ),
);

export const blockDrawerSchema = ts.exact<BlockDrawer>()(
  blocksDocument.def(
    'BlockDrawer',
    ts.robject({
      '@block/drawer': blockDrawerInputSchema,
    }),
  ),
);

export const blockDrawerTriggerableSchema = ts.exact<BlockDrawerTriggerable>()(
  blocksDocument.def(
    'BlockDrawerTriggerable',
    ts.robject({
      '@block/drawer': blockDrawerPropsSchema,
    }),
  ),
);
