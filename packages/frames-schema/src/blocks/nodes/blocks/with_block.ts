import type { Definition, Schema } from '@noemata/tinyschema';
import type { AbstractBlock } from '../../block.ts';
import { withVariantsSchema } from '../with_variants.ts';
import { blockSchemaRef } from './block_schema_ref.ts';

/**
 * Combines block-specific props with flexible children.
 *
 * `T` — the block's own props (e.g. `{ extend: Record<string, Expression> }`)
 * `C` — the child node type (use `Block` to restrict to registered types)
 *
 * Children can be provided inline (any `@block/` key) or explicitly
 * via the `block` property.
 */
export type WithBlock<T, C extends AbstractBlock> = T & (C | { block: C });

/**
 * Creates a schema for `WithBlock<T, C>`. See `withVariantsSchema` for
 * the emitted JSON Schema shape — when the child is a `ts.taggedUnion`
 * (every real usage in the codebase), the result is a single flat object
 * with each variant key promoted to a property.
 *
 * `name` is required and becomes the `$defs` key for the resulting
 * Definition — pick something descriptive following the existing
 * `Block<Kind>Input` / `Block<Kind>Props` convention.
 */
export function withBlockSchema<T>(
  name: string,
  basePropsSchema: Schema<T>,
): Definition<WithBlock<T, AbstractBlock>>;
export function withBlockSchema<T, C extends AbstractBlock>(
  name: string,
  basePropsSchema: Schema<T>,
  childSchema: Schema<C>,
): Definition<WithBlock<T, C>>;
export function withBlockSchema(name: string, baseProps: Schema, childSchema?: Schema): Definition {
  return withVariantsSchema(name, baseProps, childSchema ?? blockSchemaRef, 'block');
}
