import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import type { FileScope } from '../file_layer/file_layer.ts';
import type { File } from '../file_system/file.ts';
import { FileNotFoundError } from '../file_system/file_errors.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import {
  filterTree,
  type FileTree,
  type FileTreeEntry,
  type FileTreeUpdate,
} from '../file_tree/file_tree.ts';
import type { FileContents } from './file_contents.ts';

/** What a selection reads from its working directory. */
export interface SelectedDirectory {
  readonly tree: FileTree;
  readonly contents: FileContents;
  subscribe(listener: (update: FileTreeUpdate) => void): Unsubscribe;
}

/**
 * The paths of a working directory that `scope` selects, and the changes
 * among them. The tree is the directory's current tree filtered to the scope,
 * computed once per directory tree. A listener runs after a refresh that
 * changed a selected path, with the selected changes only; a refresh that
 * changed nothing in the scope calls no listener.
 */
export class FileSelection {
  readonly scope: FileScope;
  private readonly directory: SelectedDirectory;
  private readonly matches: (path: string) => boolean;
  private filtered: { source: FileTree; tree: FileTree } | null = null;
  private readonly listeners = new Set<(update: FileTreeUpdate) => void>();
  private unsubscribe: Unsubscribe | null = null;

  constructor(directory: SelectedDirectory, scope: FileScope) {
    this.directory = directory;
    this.scope = scope;
    this.matches = createPathMatcher(scope);
  }

  /** Whether `scope` selects `path`, whether or not the current tree holds it. */
  selects(path: string): boolean {
    return this.matches(path);
  }

  /** The selected entries of the directory's current tree. Reads nothing. */
  get tree(): FileTree {
    return this.treeOf(this.directory.tree);
  }

  entry(path: string): FileTreeEntry | null {
    return this.tree.entries.get(path) ?? null;
  }

  entries(): FileTreeEntry[] {
    return [...this.tree.entries.values()];
  }

  /** Reads the contents at the entries of the current tree. Throws `FileNotFoundError` for a path the selection does not hold. */
  async read(paths: readonly string[], signal: AbortSignal): Promise<File[]> {
    const tree = this.tree;
    const entries = paths.map((path) => {
      const entry = tree.entries.get(path);
      if (entry === undefined) {
        throw new FileNotFoundError(`File not found: ${path}`);
      }
      return entry;
    });
    return this.directory.contents.read(entries, signal);
  }

  /**
   * The contents at `paths` now: at the current tree for a path the selection
   * holds, and the current contents from the working directory's layers for
   * any other path. Throws `FileNotFoundError` for a path no layer holds.
   */
  current(paths: readonly string[], signal: AbortSignal): Promise<File[]> {
    const tree = this.tree;
    return this.directory.contents.read(
      paths.map((path) => tree.entries.get(path) ?? { path, hash: null }),
      signal,
    );
  }

  /** Calls `listener` after a refresh changed a selected path. */
  subscribe(listener: (update: FileTreeUpdate) => void): Unsubscribe {
    this.listeners.add(listener);
    this.unsubscribe ??= this.directory.subscribe((update) => this.deliver(update));
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.unsubscribe?.();
        this.unsubscribe = null;
      }
    };
  }

  private deliver(update: FileTreeUpdate): void {
    const changes = update.changes.filter((change) => this.matches(change.path));
    if (changes.length === 0) {
      return;
    }
    const prev =
      this.filtered?.source === update.prev
        ? this.filtered.tree
        : filterTree(update.prev, this.matches);
    const next = filterTree(update.next, this.matches);
    this.filtered = { source: update.next, tree: next };
    const selected = { prev, next, changes };
    this.listeners.forEach((listener) => listener(selected));
  }

  private treeOf(source: FileTree): FileTree {
    if (this.filtered === null || this.filtered.source !== source) {
      this.filtered = { source, tree: filterTree(source, this.matches) };
    }
    return this.filtered.tree;
  }
}
