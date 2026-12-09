import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../schema_documents.ts';
import type { ExpressibleStringOrBlock } from '../expressible_block.ts';
import { expressibleStringOrBlockSchema } from '../expressible_block.ts';

/**
 * Authored empty state for a visualization block — what renders when the
 * block's result resolved successfully but has nothing to show (zero rows, an
 * all-empty series, a null scalar).
 *
 * Either a one-line reason shown in place of the block's default message ("No
 * rows" / "No data") — say *why* there is nothing, e.g. `"No other logs from
 * this service within ±2 minutes."` — or a block rendered in the empty slot
 * instead, e.g. an `@block/link` to setup docs. The block arm is only mounted
 * when the result is actually empty, so any queries inside it stay unrun
 * otherwise; combine a reason with a call-to-action by composing them in an
 * `@block/stack`.
 *
 * A block-level concern, not a panel one: emptiness is a state of the block's
 * own data, it must survive `chrome: false` (drawers routinely render viz
 * blocks bare), and only the block's shape-specific pipeline can detect it —
 * the panel, shared with the data-less `@block/panel` container, cannot.
 */
export type VizEmpty = ExpressibleStringOrBlock;

export const vizEmptySchema = ts.exact<VizEmpty>()(
  blocksDocument.def(
    'VizEmpty',
    ts.lazy(() => expressibleStringOrBlockSchema),
  ),
);
