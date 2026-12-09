import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleValue } from '../../expressible.ts';
import { expressibleValueSchema } from '../../expressible.ts';
import { expressionSchema, type Expression } from '../../expressions/index.ts';
import type { VizEmpty } from '../viz_empty.ts';
import { vizEmptySchema } from '../viz_empty.ts';

/** The `{ value, empty }` form of `@block/from_block_json`. */
export interface BlockFromBlockJSONProps {
  /** The blocks to render, usually an expression that returns them. */
  value?: ExpressibleValue<unknown>;
  /**
   * Shown when `value` holds no blocks: `null`, an empty list, or no `value`.
   * Without it, the block renders nothing.
   */
  empty?: VizEmpty;
}

/**
 * Input of `@block/from_block_json`: an expression that returns a block or list
 * of blocks, directly or as JSON text, or `{ value, empty }`. The blocks run
 * with the viewer's access and can query the database, write state, and load
 * templates. Use only values from a source you control.
 *
 * @example
 * ```json
 * {
 *   "@block/from_block_json": {
 *     "value": { "@expr/get": "workflow.GuideBlock" },
 *     "empty": "No guide for this workflow."
 *   }
 * }
 * ```
 */
export type BlockFromBlockJSONInput = Expression | BlockFromBlockJSONProps;

export type BlockFromBlockJSON = {
  '@block/from_block_json': BlockFromBlockJSONInput;
};

export const blockFromBlockJSONSchema = ts.exact<BlockFromBlockJSON>()(
  blocksDocument.def(
    'BlockFromBlockJSON',
    ts.robject({
      '@block/from_block_json': ts.oneOf([
        ts.lazy(() => expressionSchema),
        ts.object(
          { value: expressibleValueSchema, empty: ts.lazy(() => vizEmptySchema) },
          { additionalProperties: false },
        ),
      ]),
    }),
  ),
);
