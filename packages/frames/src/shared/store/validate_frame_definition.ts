import { createValidatorFromSchema } from '@noemata/tinyschema';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { viewDefinitionSchema } from '@noemata/frames-schema/view/view_definition.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { collectSchemaCheck } from './collect_schema_issues.ts';
import { FrameValidationError } from './frame_store_errors.ts';

type Validator = ReturnType<typeof createValidatorFromSchema>;

let cachedValidator: Validator | null = null;
let cachedViewValidator: Validator | null = null;

function getValidator(): Validator {
  if (!cachedValidator) {
    cachedValidator = createValidatorFromSchema(frameDefinitionSchema, {
      $id: 'FrameDefinition',
    });
  }
  return cachedValidator;
}

/**
 * Whether the frame's `view` matches {@link viewDefinitionSchema}, which the
 * view compiler requires. A frame that fails its schema elsewhere, for example
 * in a block, can still have a view that matches.
 */
export function viewMatchesSchema(document: MergedDocument<'frame_definition'>): boolean {
  cachedViewValidator ??= createValidatorFromSchema(viewDefinitionSchema, {
    $id: 'ViewDefinition',
  });
  const view: unknown = document.definition.view;
  return view !== undefined && cachedViewValidator.validate(view).valid;
}

/**
 * Validates that `document.definition` matches {@link frameDefinitionSchema}.
 * Cross-frame checks (route params against path segments, view references)
 * live elsewhere, because they require loading other frames.
 *
 * Runs the shared schema/syntax pass ({@link collectSchemaCheck}). A document
 * with a partial parsed value skips schema validation. Complete JSONC values
 * are checked despite their syntax diagnostics. Throws {@link FrameValidationError}
 * carrying every detected issue.
 */
export function validateFrameDefinition(
  document: MergedDocument<'frame_definition'>,
  id: string,
): void {
  const { issues } = collectSchemaCheck(document, getValidator());
  if (issues.length > 0) {
    throw new FrameValidationError(id, document, issues);
  }
}
