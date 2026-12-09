import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxProps } from '../layout_options.ts';
import { boxStyleSchema, boxSurfaceSchemaFields } from '../layout_options.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/** Structured props for `@block/box`. */
type BlockBoxProps = WithBlock<BoxProps, Block>;

export type BlockBoxInput = BlockBoxProps;

export type BlockBox = {
  '@block/box': BlockBoxInput;
};

const blockBoxOwnSchema: Schema<BoxProps> = ts.allOf([
  boxStyleSchema,
  ts.object(boxSurfaceSchemaFields, {}),
]);

export const blockBoxSchema = ts.exact<BlockBox>()(
  blocksDocument.def(
    'BlockBox',
    ts.robject({
      '@block/box': withBlockSchema('BlockBoxInput', blockBoxOwnSchema, blockSchemaRef),
    }),
  ),
);
