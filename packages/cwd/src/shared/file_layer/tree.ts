import type { FileEntry } from '../file_system/file.ts';

/** Marks a path that a layer deletes from the layers below it. */
export interface FileTombstone {
  path: string;
  deleted: true;
}

export type TreeEntry = FileEntry | FileTombstone;

export interface Tree<Entry extends { path: string } = FileEntry> {
  entries: Map<string, Entry>;
}

export function isTombstone(entry: TreeEntry): entry is FileTombstone {
  return 'deleted' in entry;
}
