import { connectorsFileDefinitionSchema } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import { fileSchemaCheck } from '../store/collect_schema_issues.ts';

/** Validates a connectors file and throws its JSON or schema issues. */
export const validateConnectorsFile = fileSchemaCheck(
  connectorsFileDefinitionSchema,
  'ConnectorsFile',
);
