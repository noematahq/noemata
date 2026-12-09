import type { JSONSchemaObjectType, JSONSchemaType } from '@noemata/tinyschema';

/** Pattern for a template parameter name, also the name of a form field's key. */
export const TEMPLATE_PARAMETER_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

/**
 * The `format` of a string parameter that holds a credential, declared as
 * `{ "type": "string", "format": "secret" }`. JSON Schema treats an unknown
 * format as an annotation, so editors and the runtime validator accept the
 * schema; the template layer enforces the binding rule.
 */
export const SECRET_FORMAT = 'secret';

/** Returns parameter names whose schema has `format: "secret"`. */
export function secretParameterNames(schema: JSONSchemaObjectType): string[] {
  return Object.entries(schema.properties)
    .filter(([, property]) => 'format' in property && property.format === SECRET_FORMAT)
    .map(([name]) => name);
}

/** Whether a property schema declares a `default`. */
export function hasDefault(
  property: JSONSchemaType,
): property is JSONSchemaType & { default: unknown } {
  return 'default' in property && property.default !== undefined;
}

/** The names of the required parameters without a `default`, which a caller must supply. */
export function requiredParameterNames(schema: JSONSchemaObjectType): string[] {
  return (schema.required ?? []).filter((name) => {
    const property = schema.properties[name];
    return property !== undefined && !hasDefault(property);
  });
}
