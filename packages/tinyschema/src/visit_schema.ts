import type { JSONSchemaType } from './json_schema.ts';

const schemaKeywords = new Set([
  'additionalItems',
  'unevaluatedItems',
  'contains',
  'contentSchema',
  'additionalProperties',
  'unevaluatedProperties',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
]);

const schemaArrayKeywords = new Set(['prefixItems', 'allOf', 'anyOf', 'oneOf']);
const schemaMapKeywords = new Set([
  '$defs',
  'definitions',
  'properties',
  'patternProperties',
  'dependentSchemas',
]);

/** Visits schema objects without interpreting instance data or annotations as schemas. */
export function visitSchema(
  schema: JSONSchemaType,
  callback: (node: Record<string, unknown>) => void,
): void {
  const seen = new WeakSet<object>();
  function visit(value: unknown): void {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return;
    }
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    const schema = value as Record<string, unknown>;
    for (const [key, child] of Object.entries(schema)) {
      if (key === 'items') {
        if (Array.isArray(child)) {
          child.forEach(visit);
        } else {
          visit(child);
        }
      } else if (schemaKeywords.has(key)) {
        visit(child);
      } else if (schemaArrayKeywords.has(key) && Array.isArray(child)) {
        child.forEach(visit);
      } else if (
        (schemaMapKeywords.has(key) || key === 'dependencies') &&
        child !== null &&
        typeof child === 'object' &&
        !Array.isArray(child)
      ) {
        Object.values(child).forEach(visit);
      }
    }
    callback(schema);
  }
  visit(schema);
}
