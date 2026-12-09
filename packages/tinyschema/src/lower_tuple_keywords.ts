import type { JSONSchemaType } from './json_schema.ts';
import { visitSchema } from './visit_schema.ts';

/** Lowers tuple keywords to draft 2019-09 without interpreting annotation or instance data. */
export function lowerTupleKeywords(schema: JSONSchemaType): void {
  visitSchema(schema, (schema) => {
    const prefixItems = schema.prefixItems;
    if (!Array.isArray(prefixItems)) {
      return;
    }
    delete schema.prefixItems;
    // Draft 2019-09 requires a nonempty tuple list. An empty prefix already has array semantics.
    if (prefixItems.length === 0) {
      return;
    }
    if (schema.items !== undefined) {
      schema.additionalItems = schema.items;
    }
    schema.items = prefixItems;
  });
}
