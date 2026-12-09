import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  frameIdReferenceSchema,
  routeReferenceSchema,
  routeReferencePropsSchema,
  frameIdReferencePropsSchema,
  type FrameIdReference,
  type RouteReference,
} from '../frame_reference.ts';
import { withBlockSchema, type WithBlock } from '../with_block.ts';

/**
 * The object forms of a {@link FrameReference}: a route plus params, or a
 * frame id. Also the props of `@block/frame`, whose
 * resolved runtime is injected as the context for what renders beneath.
 *
 * The `block` child renders against the resolved frame's view and seeded params
 * — its `@expr/query`, `@block/use`, `@block/search`, … all resolve there — so a
 * panel borrows another frame's semantic layer without re-declaring it. The
 * child is the only thing that renders; the render hosts (`FrameDetailPage`,
 * `RenderSurface`, `runFrame`) pass a route's own page in as that child.
 *
 * Timerange and filters are inherited from the surrounding context, not
 * re-seeded, so the subtree reacts to the host's time window and filters.
 */
type BlockFrameProps = RouteReference | FrameIdReference;

/**
 * A reference to a frame: a bare route string (shorthand for `{ route }`), the
 * {@link RouteReference} form when params are needed, or the
 * {@link FrameIdReference} form when the frame id is already in hand.
 */
export type FrameReference = string | BlockFrameProps;

/**
 * Input for `@block/frame`: {@link BlockFrameProps} plus the child subtree that
 * renders against the referenced frame, supplied via `WithBlock` — either
 * inlined as a `'@block/…'` key or through the explicit `block` property.
 */
export type BlockFrameInput = WithBlock<BlockFrameProps, Block>;

export type BlockFrame = {
  '@block/frame': BlockFrameInput;
};

export const frameReferenceSchema = ts.exact<FrameReference>()(
  blocksDocument.def(
    'FrameReference',
    ts.oneOf([ts.string(), routeReferenceSchema, frameIdReferenceSchema]),
  ),
);

// Compose each reference form separately to reject mixed route and frame id fields.
export const blockFrameInputSchema = ts.exact<BlockFrameInput>()(
  blocksDocument.def(
    'BlockFrameInput',
    ts.oneOf([
      withBlockSchema('BlockRouteWithBlock', routeReferencePropsSchema, blockSchemaRef),
      withBlockSchema('BlockFrameIdWithBlock', frameIdReferencePropsSchema, blockSchemaRef),
    ]),
  ),
);

export const blockFrameSchema = ts.exact<BlockFrame>()(
  blocksDocument.def(
    'BlockFrame',
    ts.robject({
      '@block/frame': blockFrameInputSchema,
    }),
  ),
);
