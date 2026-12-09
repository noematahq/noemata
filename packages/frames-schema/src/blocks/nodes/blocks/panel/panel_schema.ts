import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';
import type { VizProps } from './panel_props.ts';
import { vizPropsSchema } from './panel_props.ts';

/**
 * Structured props for `@block/panel`. Carries the shared {@link VizProps} —
 * the box options `width`/`height`/`padding`, the header `title`/`description`,
 * the `gap` separating header from body, the `chrome` toggle, and the `id` the
 * runtime addresses the node by — plus a single body block. `padding` is the
 * panel's inner inset, `gap` the header↔body spacing.
 */
type BlockPanelProps = WithBlock<VizProps, Block>;

export type BlockPanelInput = BlockPanelProps;

export type BlockPanel = {
  '@block/panel': BlockPanelInput;
};

export const blockPanelSchema: Definition<BlockPanel> = blocksDocument.def(
  'BlockPanel',
  ts.robject({
    '@block/panel': withBlockSchema(
      'BlockPanelInput',
      vizPropsSchema,
      ts.lazy(() => blockSchema),
    ),
  }),
);
