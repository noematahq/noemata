import {
  selectAffectedFrames,
  type AffectedFrameOptions,
  type FrameSelection,
} from '../checks/selection.ts';
import type { AffectedCheckOutcome, CheckDiagnostics } from '../checks/outcome.ts';

/** Validates the selected files without opening a database connection. */
export async function validateSelection({
  store,
  only,
}: FrameSelection): Promise<CheckDiagnostics> {
  const { diagnostics } = await store.validateAll({ only });
  return { validation: diagnostics, tests: { errors: [], warnings: [] } };
}

/** Selects affected checkout files and validates their schemas and references. */
export async function validateAffectedFrames(
  options: AffectedFrameOptions,
): Promise<AffectedCheckOutcome> {
  const selection = await selectAffectedFrames(options);
  if (!('selected' in selection)) {
    return selection;
  }
  return { completed: await validateSelection(selection.selected) };
}
