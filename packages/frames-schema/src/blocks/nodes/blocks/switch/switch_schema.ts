import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@block/switch`. A record with a single key — the context
 * state slot to bind — whose value is a case map: each key is a value the
 * control can write, mapped to its segment label (an `ExpressibleString`).
 * Selecting a segment writes its key to the bound slot.
 *
 * The interactive mirror of `@block/case` / `@expr/case`: those *read* a
 * discriminant to pick a branch, whereas `@block/switch` *writes* the
 * discriminant a `@block/case` reads. The slot must be declared in a
 * surrounding `@block/context` (bound read/write via `@expr/context_state`);
 * seed it to pre-select a segment.
 *
 * @example
 * ```json
 * {
 *   "@block/switch": {
 *     "traces_mode": {
 *       "Recent": "Recent",
 *       "Slowest": "Slowest",
 *       "Errors": "Errors"
 *     }
 *   }
 * }
 * ```
 */
export type BlockSwitchInput = Record<string, Record<string, ExpressibleString>>;

const blockSwitchInputSchema = ts.exact<BlockSwitchInput>()(
  blocksDocument.def(
    'BlockSwitchInput',
    ts.object(
      {},
      {
        minProperties: 1,
        maxProperties: 1,
        additionalProperties: ts.object(
          {},
          { minProperties: 1, additionalProperties: expressibleStringSchema },
        ),
      },
    ),
  ),
);

export type BlockSwitch = {
  '@block/switch': BlockSwitchInput;
};

export const blockSwitchSchema = ts.exact<BlockSwitch>()(
  blocksDocument.def(
    'BlockSwitch',
    ts.robject({
      '@block/switch': blockSwitchInputSchema,
    }),
  ),
);
