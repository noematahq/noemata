import { createValidatorFromSchema } from '@noemata/tinyschema';
import { secretDefinitionSchema } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { collectSchemaIssues } from '../store/collect_schema_issues.ts';
import { FrameValidationError } from '../store/frame_store_errors.ts';
import type { SecretDocument } from './secret_document.ts';

let validator: ReturnType<typeof createValidatorFromSchema> | null = null;
/**
 * Validates credential metadata without retrieving credential material. The
 * error omits source snippets, so a value pasted into a declaration does not
 * reach logs or command results.
 */
export function validateSecretFile(document: SecretDocument): void {
  const issues = collectSchemaIssues(
    document,
    (validator ??= createValidatorFromSchema(secretDefinitionSchema)),
  );
  if (issues.length > 0) {
    throw new FrameValidationError(document.path, document, issues, { snippets: false });
  }
}
