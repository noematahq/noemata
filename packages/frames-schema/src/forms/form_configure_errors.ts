import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { requiredParameterNames } from '../templates/template_parameters.ts';
import { formFieldsOf, parameterNameOf, type FormConfigure } from './form_definition.ts';

/**
 * Checks an authored `configure` against the template's `parameters`: every
 * `params.<name>` key names a declared property, no key has two fields, and
 * every required property without a default has a `params.<name>` field.
 * Keys without `params.` are form-local and are not checked against the
 * parameters. Returns one message per problem.
 */
export function formConfigureErrors(
  configure: FormConfigure,
  parameters: JSONSchemaObjectType,
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const filled = new Set<string>();
  for (const field of formFieldsOf(configure)) {
    const name = parameterNameOf(field.key);
    if (seen.has(field.key)) {
      errors.push(`Form field "${field.key}" is declared twice.`);
    } else if (name !== null && !(name in parameters.properties)) {
      errors.push(`Form field "${field.key}" does not name a template parameter.`);
    }
    seen.add(field.key);
    if (name !== null) {
      filled.add(name);
    }
  }
  for (const name of requiredParameterNames(parameters)) {
    if (!filled.has(name)) {
      errors.push(`Required template parameter "${name}" has no form field "params.${name}".`);
    }
  }
  return errors;
}
