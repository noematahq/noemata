import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockStackProps } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxStyleProps, StackLayoutProps } from '../layout_options.ts';
import { boxStyleSchema, stackLayoutSchema } from '../layout_options.ts';

/** Own props for `@block/column`. A `@block/stack` with `direction: 'column'` fixed. */
export type BlockColumnProps = BoxStyleProps &
  StackLayoutProps & {
    items: BlockStackProps['items'];
  };

/** Full input for `@block/column`. */
export type BlockColumnInput = Block[] | BlockColumnProps;

export type BlockColumn = {
  '@block/column': BlockColumnInput;
};

const blockColumnPropsSchema = ts.exact<BlockColumnProps>()(
  blocksDocument.def(
    'BlockColumnProps',
    ts.allOf(
      [
        boxStyleSchema,
        stackLayoutSchema,
        ts.object({ items: ts.array(ts.lazy(() => blockSchema)) }, { required: ['items'] }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

const blockColumnInputSchema = ts.exact<BlockColumnInput>()(
  blocksDocument.def(
    'BlockColumnInput',
    ts.oneOf([ts.array(ts.lazy(() => blockSchema)), blockColumnPropsSchema]),
  ),
);

export const blockColumnSchema = ts.exact<BlockColumn>()(
  blocksDocument.def(
    'BlockColumn',
    ts.robject({
      '@block/column': blockColumnInputSchema,
    }),
  ),
);
