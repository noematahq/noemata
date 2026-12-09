import { createValidatorFromSchema } from '@noemata/tinyschema';
import { InvalidProjectLocalConfigError } from '../project_config_errors.ts';
import { projectLocalConfigSchema, type ProjectLocalConfig } from './project_local_config.ts';

let validator: ReturnType<typeof createValidatorFromSchema> | undefined;

/** Parses and validates a `noemata.local.json` document, labeling errors with `source`. */
export function parseProjectLocalConfig(content: string, source: string): ProjectLocalConfig {
  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch (cause) {
    throw new InvalidProjectLocalConfigError(source, 'Invalid JSON.', { cause });
  }
  validator ??= createValidatorFromSchema(projectLocalConfigSchema);
  const result = validator.validate(document);
  if (!result.valid) {
    throw new InvalidProjectLocalConfigError(
      source,
      result.errors
        .map(
          ({ instanceLocation, error }) => `${instanceLocation.replace(/^#/, '') || '/'}: ${error}`,
        )
        .join('\n'),
    );
  }
  // The schema establishes the document shape; $schema is only an editor annotation.
  const { $schema: _schema, ...config } = document as ProjectLocalConfig;
  return config;
}
