import { createValidatorFromSchema } from '@noemata/tinyschema';
import { projectConfigSchema, type ProjectConfig } from './project_config.ts';

/** A validation message at a JSON Pointer in the authored document. */
export interface ProjectConfigIssue {
  path: string;
  message: string;
}

export type ProjectConfigValidation = { config: ProjectConfig } | { issues: ProjectConfigIssue[] };

let validator: ReturnType<typeof createValidatorFromSchema> | undefined;

/** Validates authored settings without adding runtime defaults or mutating the document. */
export function validateProjectConfig(document: unknown): ProjectConfigValidation {
  validator ??= createValidatorFromSchema(projectConfigSchema);
  const result = validator.validate(document);
  if (!result.valid) {
    return {
      issues: result.errors.map(({ instanceLocation, error }) => ({
        path: instanceLocation.replace(/^#/, ''),
        message: error,
      })),
    };
  }
  // The schema establishes the document shape; $schema is only an editor annotation.
  const { $schema: _schema, ...config } = document as ProjectConfig;
  if (config.collect && 'integrations' in config.collect) {
    return {
      issues: [
        {
          path: '/collect/integrations',
          message:
            '"collect.integrations" is no longer read; move it to the top-level "integrations" key',
        },
      ],
    };
  }
  return { config };
}
