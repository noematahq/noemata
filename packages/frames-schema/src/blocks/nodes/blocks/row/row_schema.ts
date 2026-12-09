import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockStackProps } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxStyleProps, RowLayoutProps } from '../layout_options.ts';
import { boxStyleSchema, rowLayoutSchema } from '../layout_options.ts';

/** Own props for `@block/row`. A `@block/stack` with `direction: 'row'` fixed. */
export type BlockRowProps = BoxStyleProps &
  RowLayoutProps & {
    items: BlockStackProps['items'];
  };

/** Full input for `@block/row`. */
export type BlockRowInput = Block[] | BlockRowProps;

export type BlockRow = {
  '@block/row': BlockRowInput;
};

const blockRowPropsSchema = ts.exact<BlockRowProps>()(
  blocksDocument.def(
    'BlockRowProps',
    ts.allOf(
      [
        boxStyleSchema,
        rowLayoutSchema,
        ts.object({ items: ts.array(ts.lazy(() => blockSchema)) }, { required: ['items'] }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

const blockRowInputSchema = ts.exact<BlockRowInput>()(
  blocksDocument.def(
    'BlockRowInput',
    ts.oneOf([ts.array(ts.lazy(() => blockSchema)), blockRowPropsSchema]),
  ),
);

export const blockRowSchema = ts.exact<BlockRow>()(
  blocksDocument.def(
    'BlockRow',
    ts.robject({
      '@block/row': blockRowInputSchema,
    }),
  ),
);
