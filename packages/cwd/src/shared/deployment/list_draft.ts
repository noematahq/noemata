import { DRAFT_FILES, type FileLayer } from '../file_layer/file_layer.ts';
import { isTombstone, type TreeEntry } from '../file_layer/tree.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import { isLocalPath } from '../file_store/local_path.ts';

/**
 * The changed entries of a draft, split into the entries a publication
 * compares with the deployment and the local files.
 */
export interface DraftListing {
  /**
   * The draft's publishable files and deletions. A publication compares them with
   * the deployment.
   */
  published: ReadonlyMap<string, TreeEntry>;
  /** The sorted paths of the draft's local files. No revision includes them. */
  local: readonly string[];
  /** The token of the listing. The draft answers `unchanged` to a listing that passes it while its files stay the same. */
  token: string;
}

/** Lists the draft once and separates its local files from its other entries. */
export async function listDraft(draft: FileLayer, signal: AbortSignal): Promise<DraftListing> {
  const listing = await draft.list(DRAFT_FILES, null, signal);
  if (listing === 'unchanged') {
    throw new Error('A draft listing without a known token is never unchanged');
  }
  const { entries } = listing.tree;
  const published = new Map<string, TreeEntry>();
  const local: string[] = [];
  for (const [path, entry] of entries) {
    // A draft row written before dot paths were refused is never published.
    if (isUnservedDotPath(path)) {
      continue;
    }
    if (!isLocalPath(path)) {
      published.set(path, entry);
    } else if (!isTombstone(entry)) {
      local.push(path);
    }
  }
  return { published, local: local.sort(), token: listing.token };
}
