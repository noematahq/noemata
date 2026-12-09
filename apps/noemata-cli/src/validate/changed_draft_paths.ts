import { FRAME_STORE_SCOPE } from '@noemata/frames/shared/store/frame_store_scope.ts';
import { isTombstone } from '@noemata/cwd/file_layer/tree';
import { checkoutDraft } from '../checkout/checkout_draft.ts';

/** Returns validation inputs added, edited, or deleted relative to the checkout's recorded draft bases. Untracked files count as additions. */
export async function changedDraftPaths(dir: string, signal: AbortSignal): Promise<string[]> {
  const draft = checkoutDraft(dir, signal);
  const [listing, bases] = await Promise.all([
    draft.list(FRAME_STORE_SCOPE, null, signal),
    draft.bases(signal),
  ]);
  if (listing === 'unchanged') {
    return [];
  }
  return [...listing.tree.entries.values()]
    .filter((entry) => (isTombstone(entry) ? null : entry.hash) !== bases.get(entry.path))
    .map((entry) => entry.path)
    .sort();
}
