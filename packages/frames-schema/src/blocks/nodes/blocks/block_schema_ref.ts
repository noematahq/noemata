import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import type { Block } from './index.ts';
import { BlockSchemaUnregisteredError } from './block_schema_errors.ts';

/** The registered `Block` schema, or `null` before `blocks/index.ts` loads. */
let registered: Definition<Block> | null = null;

/**
 * Resolves to the `Block` schema after `blocks/index.ts` registers it. Shared
 * schema modules use this reference to avoid importing the index while it
 * evaluates every block schema. Resolving the reference before registration
 * throws {@link BlockSchemaUnregisteredError}.
 */
export const blockSchemaRef: Schema<Block> = ts.lazy(() => {
  if (registered === null) {
    throw new BlockSchemaUnregisteredError();
  }
  return registered;
});

/** Registers the schema resolved by {@link blockSchemaRef}. */
export function registerBlockSchema(schema: Definition<Block>): void {
  registered = schema;
}
