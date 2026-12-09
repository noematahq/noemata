import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { TimerangeInput } from '@noemata/std/timerange/timerange_types.ts';
import { timerangeInputSchema } from '@noemata/std/timerange/timerange_types.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ContextFilter } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_filter.ts';
import { contextFilterSchema } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_filter.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { nodeIdSchema } from '../node_id_schema.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';
import type { FrameReference } from '../frame/frame_schema.ts';
import { frameReferenceSchema } from '../frame/frame_schema.ts';
import type { ContextExtend } from './context_extend_schema.ts';
import { contextExtendSchema } from './context_extend_schema.ts';

interface BlockContextOwnProps {
  /**
   * Optional id for this context. When set, must match {@link nodeIdSchema}
   * and be unique across the view. Registers a stable, view-unique alias onto
   * this node so its context can be retrieved via `engine.getContextById(id)`.
   */
  id?: string;
  /** Expressions whose compiled values become context bindings. */
  extend?: ContextExtend;
  /**
   * When set, seeds the `_timerange` slot for descendants from a `from` /
   * optional `to` window (defaulting `to` to `now`). Omitted → the surrounding
   * `_timerange` is inherited.
   */
  timerange?: TimerangeInput;
  /**
   * When set, resolves the referenced frame and injects its view into the
   * context — `_frameRuntime`, `_templateRegistry`, seeded params, and a fresh
   * filter scope — so descendants render against that frame's semantic layer
   * (the same bindings `@block/frame` injects, without rendering its page). A
   * bare string is shorthand for `{ route }`; use `{ frame_id }` when the
   * already-encoded frame id is in hand.
   */
  frame?: FrameReference;
  /**
   * When set, opens a filter scope for descendants and registers these filters
   * in it. With `frame`, the scope holds only these filters; without it, the
   * surrounding scope's filters apply as well.
   */
  filters?: ContextFilter[];
}

/**
 * Props for `@block/context`. Creates a child context for descendants,
 * optionally extending it with computed bindings.
 */
export type BlockContextProps = WithBlock<BlockContextOwnProps, Block>;

const blockContextOwnPropsSchema = ts.exact<BlockContextOwnProps>()(
  blocksDocument.def(
    'BlockContextOwnProps',
    ts.object({
      id: nodeIdSchema,
      extend: contextExtendSchema,
      timerange: timerangeInputSchema,
      frame: frameReferenceSchema,
      filters: ts.array(contextFilterSchema),
    }),
  ),
);

const blockContextPropsSchema: Schema<BlockContextProps> = withBlockSchema(
  'BlockContextProps',
  blockContextOwnPropsSchema,
  blockSchemaRef,
);

/**
 * A `@block/context` node creates a child context and renders its
 * children within that context scope.
 */
export type BlockContext = {
  '@block/context': BlockContextProps;
};

export const blockContextSchema = ts.exact<BlockContext>()(
  blocksDocument.def(
    'BlockContext',
    ts.robject({
      '@block/context': blockContextPropsSchema,
    }),
  ),
);
