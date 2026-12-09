import { createValidatorFromSchema } from '@noemata/tinyschema';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { collectSchemaCheck } from './collect_schema_issues.ts';
import { FrameValidationError } from './frame_store_errors.ts';

let validator: ReturnType<typeof createValidatorFromSchema> | null = null;

/**
 * Validates a standalone `*.workflows.json` file against
 * {@link workflowsFileDefinitionSchema}: the root must be `{ workflows: ... }`
 * holding named, well-formed workflow definitions. Throws
 * {@link FrameValidationError} carrying every detected issue.
 */
export function validateWorkflowsFile(
  document: MergedDocument<'workflows_file_definition'>,
  id: string,
): void {
  validator ??= createValidatorFromSchema(workflowsFileDefinitionSchema, { $id: 'WorkflowsFile' });
  const check = collectSchemaCheck(document, validator);
  document.definitionNode.recordFileCheck(check);
  if (check.issues.length > 0) {
    throw new FrameValidationError(id, document, check.issues);
  }
}
