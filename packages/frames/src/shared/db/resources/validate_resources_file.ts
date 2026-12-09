import { resourcesFileDefinitionSchema } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { fileSchemaCheck } from '../../store/collect_schema_issues.ts';

/** Validates a resources file and throws its JSON or schema issues. */
export const validateResourcesFile = fileSchemaCheck(
  resourcesFileDefinitionSchema,
  'ResourcesFile',
);
