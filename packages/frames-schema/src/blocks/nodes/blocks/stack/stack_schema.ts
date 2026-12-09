import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxStyleProps, RowLayoutProps } from '../layout_options.ts';
import { boxStyleSchema, rowLayoutSchema } from '../layout_options.ts';

export type StackDirection = 'row' | 'column';

/** Structured props for `@block/stack`. */
export type BlockStackProps = BoxStyleProps &
  RowLayoutProps & {
    direction: StackDirection;
    items: Block[];
  };

export type BlockStackInput = BlockStackProps;

export type BlockStack = {
  '@block/stack': BlockStackInput;
};

const blockStackPropsSchema = ts.exact<BlockStackProps>()(
  blocksDocument.def(
    'BlockStackProps',
    ts.allOf(
      [
        boxStyleSchema,
        rowLayoutSchema,
        ts.object(
          { direction: ts.string(['row', 'column']), items: ts.array(blockSchemaRef) },
          { required: ['direction', 'items'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

const blockStackInputSchema = ts.exact<BlockStackInput>()(
  blocksDocument.def('BlockStackInput', blockStackPropsSchema),
);

export const blockStackSchema = ts.exact<BlockStack>()(
  blocksDocument.def(
    'BlockStack',
    ts.robject({
      '@block/stack': blockStackInputSchema,
    }),
  ),
);
