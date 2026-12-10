import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { isSecretReference } from '@noemata/frames-schema/secrets/secret_reference.ts';
import { secretParameterNames } from '@noemata/frames-schema/templates/template_parameters.ts';
import { TemplateParameterError } from './template_parameter_error.ts';
import type { ParameterizedTemplateKind } from './resolve_template_parameters.ts';

/**
 * Requires every secret parameter in `supplied` to be a literal
 * `@expr/secret` reference, so a credential is never written into an
 * authored file as a value.
 */
export function checkSecretParameterBindings(
  parameters: JSONSchemaObjectType,
  supplied: Readonly<Record<string, unknown>>,
  kind: ParameterizedTemplateKind,
): void {
  for (const name of secretParameterNames(parameters)) {
    if (name in supplied && !isSecretReference(supplied[name])) {
      throw new TemplateParameterError(
        `${kind} template parameter "${name}" is a secret; bind it to { "@expr/secret": "<path>.secret.json" }.`,
        { parameter: name },
      );
    }
  }
}
