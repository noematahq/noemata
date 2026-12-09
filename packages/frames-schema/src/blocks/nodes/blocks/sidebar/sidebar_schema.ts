import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type {
  ExpressibleBoolean,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleBooleanSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ExpressibleIconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { expressibleIconTypeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';
import type { BoxSizeProps } from '../layout_options.ts';
import { boxSizeSchemaFields } from '../layout_options.ts';

export interface BlockSidebarOwnProps {
  /** Header label shown when the sidebar is open. */
  title?: ExpressibleString;
  /**
   * Open/closed binding. Resolving to a writable `Subject` (the default — an
   * in-memory `@expr/state`) makes the toggle interactive; a read-only value
   * pins the state and hides the toggle. Defaults to `@expr/state` seeded
   * `false`, so a sidebar starts collapsed.
   */
  open?: ExpressibleBoolean;
  /**
   * Icon for the reopen affordance shown while collapsed — a Lucide name, or
   * a `telemetry.sdk.language` value.
   * Defaults to `square-arrow-right`. When open, the collapse affordance always
   * uses `square-arrow-left`.
   */
  icon?: ExpressibleIconType;
}

/**
 * Props for `@block/sidebar`. The body block is supplied via `WithBlock` —
 * either inlined as `'@block/...'` or via the `block` property. The body stays
 * reduced (and mounted) even when collapsed, so its state survives a toggle.
 * Inherits {@link BoxSizeProps} (`width`/`height`/`padding`).
 */
type BlockSidebarProps = WithBlock<BoxSizeProps & BlockSidebarOwnProps, Block>;

export type BlockSidebarInput = BlockSidebarProps;

export type BlockSidebar = {
  '@block/sidebar': BlockSidebarInput;
};

const blockSidebarOwnPropsSchema: Schema<BoxSizeProps & BlockSidebarOwnProps> = ts.object(
  {
    ...boxSizeSchemaFields,
    title: expressibleStringSchema,
    open: expressibleBooleanSchema,
    icon: expressibleIconTypeSchema,
  },
  { required: [] },
);

const blockSidebarPropsSchema: Schema<BlockSidebarProps> = withBlockSchema(
  'BlockSidebarProps',
  blockSidebarOwnPropsSchema,
  ts.lazy(() => blockSchema),
);

export const blockSidebarSchema = ts.exact<BlockSidebar>()(
  blocksDocument.def(
    'BlockSidebar',
    ts.robject({
      '@block/sidebar': blockSidebarPropsSchema,
    }),
  ),
);
