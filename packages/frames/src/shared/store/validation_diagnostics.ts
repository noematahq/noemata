import { findFramePath, findPagePath } from '@noemata/frames-store/get_frame_paths.ts';
import type { FrameTree } from './frame_tree.ts';
import { FrameValidationError, type FrameValidationIssue } from './frame_store_errors.ts';

/** One `FrameStore.validateAll` finding with its workspace file and source position. */
export interface ValidationDiagnostic extends Pick<
  FrameValidationIssue,
  'path' | 'line' | 'column' | 'message' | 'snippet'
> {
  /** The frame id, page id, or workspace path under which `validateAll` reported the finding. */
  id: string;
  /** JSON pointer into the file, or `null` for an error without one. */
  pointer: string | null;
}

/**
 * Returns the workspace path of the file that a `validateAll` key names: the
 * frame file of a frame id, the page file of a page id, or the key itself for
 * any other file.
 */
export function validationPathOf(tree: FrameTree, id: string): string {
  return findFramePath(tree, id) ?? findPagePath(tree, id) ?? id;
}

/**
 * Converts an error that `validateAll` reports under `id` to diagnostics. A
 * {@link FrameValidationError} contributes its issues. Any other error is one
 * diagnostic at line 1 of `path`, the file whose validation reported it.
 */
export function errorDiagnostics(id: string, path: string, error: Error): ValidationDiagnostic[] {
  if (FrameValidationError.is(error)) {
    return error.issues.map((issue) => issueDiagnostic(id, issue));
  }
  return [{ id, path, line: 1, column: 1, pointer: null, message: error.message, snippet: null }];
}

/** Adds the reporting id to a located issue to create a validation diagnostic. */
export function issueDiagnostic(id: string, issue: FrameValidationIssue): ValidationDiagnostic {
  const { path, line, column, pointer, message, snippet } = issue;
  return { id, path, line, column, pointer, message, snippet };
}

/** Sorts `diagnostics` by path, line, column, and message, and drops repeated diagnostics. */
export function sortUniqueDiagnostics(diagnostics: ValidationDiagnostic[]): ValidationDiagnostic[] {
  const compare = (a: ValidationDiagnostic, b: ValidationDiagnostic) =>
    compareText(a.path, b.path) ||
    a.line - b.line ||
    a.column - b.column ||
    compareText(a.message, b.message);
  return diagnostics
    .sort(compare)
    .filter(
      (diagnostic, index, sorted) => index === 0 || compare(sorted[index - 1]!, diagnostic) !== 0,
    );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
