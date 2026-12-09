import { ts } from '@noemata/tinyschema';
import {
  expressibleDataTableSchema,
  type ExpressibleDataTable,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../schema_documents.ts';

/**
 * Join keys for a `defer` entry — how its rows attach to the host block's
 * rows. A bare string joins on the same-named column on both sides; a record
 * maps `{ <host column>: <defer column> }` (multiple entries form a
 * multi-key join). Matching follows SQL semantics: null keys never match,
 * and the defer's key column collapses into the host's when the names are
 * equal.
 */
export type BlockDeferOn = string | Record<string, string>;

export const blockDeferOnSchema = ts.exact<BlockDeferOn>()(
  blocksDocument.def(
    'BlockDeferOn',
    ts.oneOf([
      ts.string({ minLength: 1 }),
      ts.object({}, { additionalProperties: ts.string({ minLength: 1 }), minProperties: 1 }),
    ]),
  ),
);

/**
 * A deferred column set: an independent Table-valued query joined onto the
 * host block's rows once it lands. The host renders its `from` rows
 * immediately; each defer entry loads without suspending the host (its
 * in-flight query holds a non-blocking zone task, so headless renders still
 * wait for it) and left-joins in by {@link BlockDeferOn} when it arrives.
 *
 * Every block-level defer prop uses this shape; `@block/table`'s `defer` and
 * `@block/timeline`'s `defer` both alias it. The behaviour a caller wraps
 * around it (which columns are sortable, what a missing cell renders as,
 * whether an in-flight join blocks another feature) is the caller's; the
 * shape and the join semantics are shared.
 */
export interface BlockDefer {
  /** Table-valued source for the deferred columns. */
  from: ExpressibleDataTable;
  /** Join keys attaching this entry's rows to the host block's rows. */
  on: BlockDeferOn;
}

export const blockDeferSchema = ts.exact<BlockDefer>()(
  blocksDocument.def(
    'BlockDefer',
    ts.object(
      { from: expressibleDataTableSchema, on: blockDeferOnSchema },
      { required: ['from', 'on'], additionalProperties: false },
    ),
  ),
);
