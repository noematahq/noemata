import * as clack from '@clack/prompts';
import type { DraftPathResolution } from '@noemata/cwd/deployment/draft_update';
import type { FileMutationResult } from '@noemata/cwd/file_layer';
import { StaleContentError } from '@noemata/cwd/file_system';

/**
 * Lists each resolved path with the version used for it, each path that
 * changed while it was resolved, and the error of each other failed
 * resolution.
 */
export function reportResolutions(
  resolutions: readonly DraftPathResolution[],
  results: readonly FileMutationResult[],
): void {
  resolutions.forEach(({ path, take }, index) => {
    const result = results[index]!;
    if ('success' in result) {
      clack.log.step(`${take === 'ours' ? 'keep mine  ' : 'take theirs'} ${path}`);
    } else if (StaleContentError.is(result.error)) {
      clack.log.warn(`${path} changed while it was resolved and keeps its local version.`);
    } else {
      clack.log.error(`${path}: ${result.error.message}`);
    }
  });
}
