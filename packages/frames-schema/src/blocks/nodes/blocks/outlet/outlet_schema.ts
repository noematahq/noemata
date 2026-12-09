import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@block/outlet`. Deliberately empty — authored as
 * `{ "@block/outlet": {} }`.
 *
 * *Where* the child renders is the block's whole job, and *which* child renders
 * is the route's answer, not the author's. The fallback for a host's own route
 * lives on `@block/page`'s `default_child` rather than here, because a sibling
 * block — the tab strip marking which child is current — has to read it and
 * cannot reach into an outlet's props.
 */
export type BlockOutletInput = EmptyObject;

const blockOutletInputSchema = ts.exact<BlockOutletInput>()(
  blocksDocument.def('BlockOutletInput', ts.object({}, { additionalProperties: false })),
);

export type BlockOutlet = {
  '@block/outlet': BlockOutletInput;
};

export const blockOutletSchema = ts.exact<BlockOutlet>()(
  blocksDocument.def(
    'BlockOutlet',
    ts.robject({
      '@block/outlet': blockOutletInputSchema,
    }),
  ),
);
