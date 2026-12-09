import { runFileChecks, type FileCheckOptions } from '../checks/files.ts';
import { validateAffectedFrames } from './validate_affected.ts';

/** Validates files affected by manual path, glob, or draft selection. */
export async function runFilesValidation(options: FileCheckOptions): Promise<void> {
  await runFileChecks(
    options,
    {
      title: 'Validate files',
      running: 'Checking affected frames…',
      finished: 'Frames checked.',
      scope: 'frames',
      success: 'Affected frames are valid.',
    },
    (selection) => validateAffectedFrames(selection),
  );
}
