import {
  coalesceSchemaErrors,
  createValidatorFromJSONSchema,
  type JSONSchemaObjectType,
  ValidationError,
} from '@noemata/tinyschema';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { unescapePointerSegment } from '@noemata/cwd/json';
import type { TemplateDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { SecretHandle } from '@noemata/secrets/shared/secret_handle.ts';
import {
  hasDefault,
  requiredParameterNames,
  secretParameterNames,
  TEMPLATE_PARAMETER_NAME_PATTERN,
} from '@noemata/frames-schema/templates/template_parameters.ts';
import { isSecretReference } from '@noemata/frames-schema/secrets/secret_reference.ts';
import type { EntryTemplateKind } from '../document/entry_definition_node.ts';
import { checkSecretParameterBindings } from './secret_parameters.ts';
import { TemplateParameterError } from './template_parameter_error.ts';

/** Template kind used in parameter error messages. */
export type ParameterizedTemplateKind =
  'Workflow' | 'Resource' | 'Block' | 'Expression' | 'Connector';

/** The parameter schema of a `reference` template: no parameters. */
export const EMPTY_PARAMETERS: JSONSchemaObjectType = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

/** The body of a template and its parameter schema; a `reference` takes no parameters. */
export function templateBodyAndParameters<T>(definition: TemplateDefinition<T>): {
  body: T;
  parameters: JSONSchemaObjectType;
} {
  return 'reference' in definition
    ? { body: definition.reference, parameters: EMPTY_PARAMETERS }
    : { body: definition.partial.template, parameters: definition.partial.parameters };
}

/**
 * Checks supplied parameter names against `schema` without validating values:
 * unknown names and required names without a default are rejected. For
 * parameters whose values are expressions evaluated later.
 */
export function checkTemplateParameterNames(
  schema: JSONSchemaObjectType,
  supplied: Readonly<Record<string, unknown>>,
  kind: ParameterizedTemplateKind,
): void {
  const declared = isPlainObject(schema.properties) ? schema.properties : {};
  for (const name of Object.keys(declared)) {
    validateParameterName(name, kind);
  }
  const unknown = Object.keys(supplied).filter((name) => !(name in declared));
  if (unknown.length > 0) {
    throw new TemplateParameterError(
      `${kind} template has no parameter ${unknown.map((name) => `"${name}"`).join(', ')}.`,
    );
  }
  const missing = requiredParameterNames(schema).filter((name) => !(name in supplied));
  if (missing.length > 0) {
    throw new TemplateParameterError(
      `${kind} template requires parameter ${missing.map((name) => `"${name}"`).join(', ')}.`,
    );
  }
}

/**
 * Checks parameters as an authored entry supplies them: names as in
 * {@link checkTemplateParameterNames}, secret parameters bound to literal
 * `@expr/secret` references, and the other values against their property
 * schemas. Omitted parameters with a default are accepted.
 */
export function checkAuthoredTemplateParameters(
  schema: JSONSchemaObjectType,
  supplied: Readonly<Record<string, unknown>>,
  kind: ParameterizedTemplateKind,
): void {
  checkTemplateParameterNames(schema, supplied, kind);
  checkSecretParameterBindings(schema, supplied, kind);
  const secrets = new Set(
    Object.keys(supplied).filter((name) => isSecretReference(supplied[name])),
  );
  const validation = createValidatorFromJSONSchema(
    withOpenProperties({ ...schema, required: [] }, secrets),
  ).validate(supplied);
  if (validation.errors.length > 0) {
    // The first segment of the issue's pointer is the parameter.
    const [issue] = coalesceSchemaErrors(validation.errors);
    const parameter = issue?.pointer.split('/')[1];
    if (issue === undefined || parameter === undefined || parameter === '') {
      throw new TemplateParameterError(
        `The parameters do not match the template: ${new ValidationError(validation.errors).message}`,
      );
    }
    const name = unescapePointerSegment(decodeURIComponent(parameter));
    throw new TemplateParameterError(
      `Parameter "${name}" does not match the template: ${issue.message}`,
      { parameter: name },
    );
  }
}

/**
 * A template's parameter schema with what every use of the template reads:
 * the defaults, the names of the secret parameters, and the compiled
 * validator.
 */
export interface PreparedTemplateParameters {
  /** The default of each property that declares one, by parameter name. */
  readonly defaults: ReadonlyArray<readonly [name: string, value: unknown]>;
  /** The names of the parameters with `format: "secret"`. */
  readonly secrets: ReadonlySet<string>;
  /** Validates a complete parameter object with a stand-in for each secret. */
  readonly validator: ReturnType<typeof createValidatorFromJSONSchema>;
}

/**
 * Checks the parameter schema of a template and compiles its validator.
 * Throws a `TemplateParameterError` for a schema that is no JSON Schema
 * object with a properties map, and for a parameter name that is not allowed.
 */
function prepareTemplateParameters(
  schema: JSONSchemaObjectType,
  kind: ParameterizedTemplateKind,
): PreparedTemplateParameters {
  if (!isPlainObject(schema) || schema.type !== 'object' || !isPlainObject(schema.properties)) {
    throw new TemplateParameterError(
      `${kind} template parameters must be a JSON Schema object with a properties map.`,
    );
  }
  const defaults: Array<readonly [string, unknown]> = [];
  for (const [name, propertySchema] of Object.entries(schema.properties)) {
    validateParameterName(name, kind);
    if (hasDefault(propertySchema)) {
      defaults.push([name, propertySchema.default]);
    }
  }
  const secrets = new Set(secretParameterNames(schema));
  return {
    defaults,
    secrets,
    validator: createValidatorFromJSONSchema(withOpenProperties(schema, secrets)),
  };
}

/** The label of each kind of entry template in parameter error messages. */
export const ENTRY_TEMPLATE_LABELS = {
  resource: 'Resource',
  connector: 'Connector',
  workflow: 'Workflow',
} as const satisfies Record<EntryTemplateKind, ParameterizedTemplateKind>;

/**
 * {@link prepareTemplateParameters} for the parameter schema of a `partial`
 * template of `kind`. Every reader of
 * `ParameterizedDefinitionNode.preparedParameters` passes this function, so a
 * file load and a run read one prepared schema.
 */
export function prepareEntryTemplateParameters(
  parameters: JSONSchemaObjectType,
  kind: EntryTemplateKind,
): PreparedTemplateParameters {
  return prepareTemplateParameters(parameters, ENTRY_TEMPLATE_LABELS[kind]);
}

/**
 * Applies property defaults and validates the complete parameter object. A
 * parameter with `format: "secret"` must hold an opaque credential handle; it
 * is checked here and left out of the JSON Schema validation, which cannot
 * describe a handle.
 */
export function bindTemplateParameters(
  prepared: PreparedTemplateParameters,
  supplied: Readonly<Record<string, unknown>>,
  kind: ParameterizedTemplateKind,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const [name, value] of prepared.defaults) {
    params[name] = structuredClone(value);
  }
  Object.assign(params, supplied);
  for (const name of Object.keys(supplied)) {
    validateParameterName(name, kind);
  }
  const { secrets } = prepared;
  for (const name of secrets) {
    if (name in params && !SecretHandle.is(params[name])) {
      throw new TemplateParameterError(
        `${kind} template parameter "${name}" is a secret and must be bound with @expr/secret.`,
      );
    }
  }
  // A handle is not JSON. Validate with a stand-in in its place so presence and
  // object constraints such as `required` and `minProperties` still apply.
  const validation = prepared.validator.validate(
    Object.fromEntries(
      Object.entries(params).map(([name, value]) => [name, secrets.has(name) ? '' : value]),
    ),
  );
  if (validation.errors.length > 0) {
    throw new ValidationError(validation.errors);
  }
  return params;
}

/**
 * {@link bindTemplateParameters} over the parameter schema `schema`, for a
 * caller without a node that keeps the prepared schema.
 */
export function resolveTemplateParameters(
  schema: JSONSchemaObjectType,
  supplied: Readonly<Record<string, unknown>>,
  kind: ParameterizedTemplateKind,
): Record<string, unknown> {
  return bindTemplateParameters(prepareTemplateParameters(schema, kind), supplied, kind);
}

let referenceParameters: PreparedTemplateParameters | undefined;

/**
 * Validates the params that a use supplies to a `reference` template, which
 * takes none, and returns the empty parameter object.
 */
export function bindReferenceParameters(
  supplied: Readonly<Record<string, unknown>>,
  kind: ParameterizedTemplateKind,
): Record<string, unknown> {
  // The empty schema declares no parameter, so its preparation reads no kind.
  referenceParameters ??= {
    defaults: [],
    secrets: new Set(),
    validator: createValidatorFromJSONSchema(EMPTY_PARAMETERS),
  };
  return bindTemplateParameters(referenceParameters, supplied, kind);
}

/** `schema` with the named properties accepting any value. */
function withOpenProperties(
  schema: JSONSchemaObjectType,
  names: ReadonlySet<string>,
): JSONSchemaObjectType {
  if (names.size === 0) {
    return schema;
  }
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([name, property]) => [
        name,
        names.has(name) ? {} : property,
      ]),
    ),
  };
}

function validateParameterName(name: string, kind: ParameterizedTemplateKind): void {
  if (!TEMPLATE_PARAMETER_NAME_PATTERN.test(name)) {
    throw new TemplateParameterError(
      `${kind} template parameter "${name}" must start with a letter and contain only letters, numbers, underscores, or hyphens. Names beginning with "_" are reserved for runtime context.`,
    );
  }
}
