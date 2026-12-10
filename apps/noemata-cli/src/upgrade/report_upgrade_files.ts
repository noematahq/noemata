import * as clack from '@clack/prompts';
import type { UpgradeFileReview } from './upgrade_review.ts';

/** Prints file counts or complete diffs, combining comparisons when both diffs and counts match. */
export function reportUpgradeFiles(review: UpgradeFileReview, options: { verbose: boolean }): void {
  const identical =
    review.publicationDiff === review.workspaceDiff &&
    review.publicationSummary === review.workspaceSummary;
  if (!options.verbose) {
    if (identical) {
      clack.log.step(`Publication and workspace: ${review.publicationSummary}`);
    } else {
      clack.log.step(`Publication: ${review.publicationSummary}`);
      clack.log.step(`Workspace: ${review.workspaceSummary}`);
    }
    return;
  }
  clack.log.message(
    `${identical ? 'Publication and workspace changes' : 'Publication changes'}:\n${review.publicationDiff || '(no file changes)'}`,
  );
  if (!identical) {
    clack.log.message(`Workspace changes:\n${review.workspaceDiff || '(no file changes)'}`);
  }
}
