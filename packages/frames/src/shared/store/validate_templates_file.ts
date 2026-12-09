import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import { fileSchemaCheck } from './collect_schema_issues.ts';

/**
 * Validates a standalone `*.templates.json` file against
 * {@link templatesFileDefinitionSchema}. The root must be `{ templates: ... }`,
 * where `templates` holds optional `blocks` and `expressions` maps of named
 * template definitions with valid contents. Throws
 * {@link FrameValidationError} carrying every detected issue.
 */
export const validateTemplatesFile = fileSchemaCheck(
  templatesFileDefinitionSchema,
  'TemplatesFile',
);
