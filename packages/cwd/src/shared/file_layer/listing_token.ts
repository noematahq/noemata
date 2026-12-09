import { hashFileContents } from '../file_system/file_hash.ts';
import { isTombstone, type Tree, type TreeEntry } from './tree.ts';

/** Token of a layer whose only cheap description of its state is the listing itself. */
export function listingToken(tree: Tree<TreeEntry>): string {
  const lines = [...tree.entries.values()]
    .map((entry) => `${entry.path}\0${isTombstone(entry) ? 'deleted' : entry.hash}`)
    .sort();
  return hashFileContents({ string: lines.join('\n') });
}
