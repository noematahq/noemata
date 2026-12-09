import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blockSchemaRef } from './blocks/block_schema_ref.ts';

/** A block slot: a whole `Block`, or an expression resolving to one. */
export type ExpressibleBlock = Expressible<Block>;

export const expressibleBlockSchema: Definition<ExpressibleBlock> = asExpressibleSchema(
  'ExpressibleBlock',
  blockSchemaRef,
);

/**
 * A label slot: a string, a whole `Block` when the label needs chrome, or an
 * expression resolving to either — `@block/stat`'s `title`, a viz `empty`.
 *
 * One slot over `string | Block`, NOT `oneOf([ExpressibleString, blockSchema])`.
 * A union of an expressible arm and a plain arm gives the expression arm only
 * `string`, so an `@expr/case` that returns a bare label for one branch and a
 * rich block for another satisfies neither arm.
 */
export type ExpressibleStringOrBlock = Expressible<string | Block>;

export const expressibleStringOrBlockSchema: Definition<ExpressibleStringOrBlock> =
  asExpressibleSchema('ExpressibleStringOrBlock', ts.oneOf([ts.string(), blockSchemaRef]));
