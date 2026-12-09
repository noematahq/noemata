import { createValidatorFromSchema } from '@noemata/tinyschema';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { collectSchemaIssues } from './collect_schema_issues.ts';
import { FrameValidationError } from './frame_store_errors.ts';

type Validator = ReturnType<typeof createValidatorFromSchema>;

let cachedValidator: Validator | null = null;

function getValidator(): Validator {
  if (!cachedValidator) {
    cachedValidator = createValidatorFromSchema(pageDefinitionSchema, {
      $id: 'PageDefinition',
    });
  }
  return cachedValidator;
}

/**
 * Validates that `document.definition` matches {@link pageDefinitionSchema}.
 * Cross-route checks — a page colliding with a frame that has a page, a page
 * with no view to render against, a page introducing an undeclared route param —
 * live in {@link validateRoute}, since they require the whole route trie.
 * Throws {@link FrameValidationError} carrying every detected issue.
 *
 * Shares its schema/syntax core with `validate_frame_definition.ts` via
 * {@link collectSchemaIssues} — including its memoization, which matters
 * because `resolveView` re-validates a page-served leaf on every resolve.
 */
export function validatePageDefinition(
  document: MergedDocument<'page_definition'>,
  id: string,
): void {
  const issues = collectSchemaIssues(document, getValidator());

  if (issues.length > 0) {
    throw new FrameValidationError(id, document, issues);
  }
}
