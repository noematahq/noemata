import * as clack from '@clack/prompts';
import type { PublicationConflict } from '@noemata/cwd/deployment/classify_publication_path';
import { formatConflicts } from './format_conflicts.ts';

/** A conflicting path of a fetch, and the version `--accept-ours` or `--accept-theirs` used for it. */
export interface AcceptedConflict extends PublicationConflict {
  side: 'ours' | 'theirs';
}

/** Lists the conflicts that `--accept-ours` or `--accept-theirs` resolved, grouped by the version used for each. */
export function reportAcceptedConflicts(
  conflicts: readonly AcceptedConflict[],
  options: { dryRun: boolean },
): void {
  const { dryRun } = options;
  const ours = conflicts.filter(({ side }) => side === 'ours');
  const theirs = conflicts.filter(({ side }) => side === 'theirs');
  if (ours.length > 0) {
    clack.log.info(
      `${dryRun ? 'Would keep' : 'Kept'} your version of ${ours.length} path(s) the deployment changed too:\n${formatConflicts(ours)}`,
    );
  }
  if (theirs.length > 0) {
    clack.log.warn(
      `${dryRun ? 'Would take' : 'Took'} the deployment's version of ${theirs.length} path(s) you changed too:\n${formatConflicts(theirs)}`,
    );
  }
}
