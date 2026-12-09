import type { FileEntry } from '../file_system/file.ts';

/** An entry of a file tree, with the id of the layer that holds its contents. */
export interface FileTreeEntry extends FileEntry {
  layer: string;
}

/**
 * A snapshot of file entries at one point in time. Trees are immutable; refresh
 * creates a new tree, and earlier references retain their entries.
 */
export interface FileTree {
  /** Two trees of one working directory with equal ids hold equal entries. */
  id: string;
  entries: ReadonlyMap<string, FileTreeEntry>;
}

/**
 * One path whose entry differs between two trees. `prev` is `null` for a path
 * the earlier tree did not hold and `next` for one the later tree does not
 * hold. The contents changed when the hashes differ; the entry moved between
 * layers when only the layer differs.
 */
export interface FileChange {
  path: string;
  prev: FileTreeEntry | null;
  next: FileTreeEntry | null;
}

/** One refresh: the tree before, the tree after, and the paths whose entries differ. */
export interface FileTreeUpdate {
  prev: FileTree;
  next: FileTree;
  changes: readonly FileChange[];
}

export const EMPTY_FILE_TREE: FileTree = { id: 'empty', entries: new Map() };

/** The changes that turn `prev` into `next`: one per path whose entry differs. */
export function diffTrees(prev: FileTree, next: FileTree): FileChange[] {
  const changes: FileChange[] = [];
  for (const entry of next.entries.values()) {
    const previous = prev.entries.get(entry.path) ?? null;
    if (previous === null || !sameEntry(previous, entry)) {
      changes.push({ path: entry.path, prev: previous, next: entry });
    }
  }
  for (const previous of prev.entries.values()) {
    if (!next.entries.has(previous.path)) {
      changes.push({ path: previous.path, prev: previous, next: null });
    }
  }
  return changes;
}

/** Whether the contents of a change differ, as opposed to only the layer that holds them. */
export function contentsChanged(change: FileChange): boolean {
  return (change.prev?.hash ?? null) !== (change.next?.hash ?? null);
}

/** The entries of `tree` that `matches` selects, under the same id. */
export function filterTree(tree: FileTree, matches: (path: string) => boolean): FileTree {
  const entries = new Map<string, FileTreeEntry>();
  for (const entry of tree.entries.values()) {
    if (matches(entry.path)) {
      entries.set(entry.path, entry);
    }
  }
  return { id: tree.id, entries };
}

function sameEntry(a: FileTreeEntry, b: FileTreeEntry): boolean {
  return a.hash === b.hash && a.layer === b.layer;
}
