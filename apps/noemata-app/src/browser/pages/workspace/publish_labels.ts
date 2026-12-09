import type { PublishConflict } from './publish_types.ts';

/** Describes each conflict kind. */
export const CONFLICT_KIND_LABELS: Record<PublishConflict['kind'], string> = {
  'both-edited': 'You and someone else both changed this file',
  'both-added': 'You and someone else both added this file',
  'first-run-divergent': 'Your copy differs from the published one, with no shared starting point',
  'edited-locally-deleted-remotely': 'You changed this file; someone else deleted it',
  'deleted-locally-edited-remotely': 'You deleted this file; someone else changed it',
};

/** The title of the local files section, which the page uses to keep the section's open state. */
export const LOCAL_FILES_TITLE = "Local files that won't be published";
