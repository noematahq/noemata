import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/** Structured props for `@block/layers`. */
type BlockLayersProps = {
  layers: Block[];
};

/**
 * Progressive input for `@block/layers`.
 * - An array of blocks (shorthand)
 * - A `BlockLayersProps` object
 */
export type BlockLayersInput = Block[] | BlockLayersProps;

export type BlockLayers = {
  '@block/layers': BlockLayersInput;
};

const blockLayersPropsSchema = ts.exact<BlockLayersProps>()(
  blocksDocument.def(
    'BlockLayersProps',
    ts.object(
      {
        layers: ts.array(ts.lazy(() => blockSchema)),
      },
      { required: ['layers'], additionalProperties: false },
    ),
  ),
);

const blockLayersInputSchema = ts.exact<BlockLayersInput>()(
  blocksDocument.def(
    'BlockLayersInput',
    ts.oneOf([ts.array(ts.lazy(() => blockSchema)), blockLayersPropsSchema]),
  ),
);

export const blockLayersSchema = ts.exact<BlockLayers>()(
  blocksDocument.def(
    'BlockLayers',
    ts.robject({
      '@block/layers': blockLayersInputSchema,
    }),
  ),
);
