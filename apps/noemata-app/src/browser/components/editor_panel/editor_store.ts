import {
  FileNotFoundError,
  StaleContentError,
  hashFileContents,
  type Condition,
  type File,
} from '@noemata/cwd/file_system';
import type { FileChange } from '@noemata/cwd/file_tree';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import { textContents } from '@noemata/cwd/file_system';
import type { EditorWorkingDirectory } from '../../workspace/editor_working_directory.ts';
import { EditableFileHandle } from './editable_file_handle.ts';
import type { ResolveFileAccess } from './file_access.ts';
import { ReadOnlyFileError } from './editor_store_errors.ts';

/**
 * A pending conflict on an open file: the disk version diverged from our
 * last-synced baseline while the buffer had unsaved edits. `modified` carries
 * the disk contents (offered as "Accept theirs"); `deleted` means the file was
 * removed under us.
 */
export type FileConflict = { type: 'modified'; theirContents: string } | { type: 'deleted' };

/**
 * Text displayed by the editor. `file` is the saved file that supplied the
 * text, or `null` when the text came from an open file's buffer.
 */
export interface EditorText {
  text: string;
  file: File | null;
}

export interface EditorStoreSnapshot {
  openPaths: readonly string[];
  activePath: string | null;
  handles: ReadonlyMap<string, EditableFileHandle>;
  conflicts: ReadonlyMap<string, FileConflict>;
}

/**
 * Owns the set of files open in the editor panel and reconciles them with the
 * workspace. A framework-agnostic external store: React reads it via
 * `useSyncExternalStore`, and per-tab dirty state is observed directly on each
 * {@link EditableFileHandle} (so a keystroke re-renders only its tab, not the
 * whole panel — the store only `notify`s on open/close/activate/conflict).
 *
 * Conflict policy (VS Code-style, no merge): when an open file changes on disk,
 * a clean buffer is silently reset to the new contents; a buffer with unsaved
 * edits raises a {@link FileConflict} resolved by {@link acceptRemote} /
 * {@link keepLocal}. Own-save echoes are recognised by hash and ignored.
 */
export class EditorStore {
  private readonly handles = new Map<string, EditableFileHandle>();
  /** path → hash of the contents we last wrote or read (echo guard + CAS base). */
  private readonly baselines = new Map<string, string>();
  private readonly unsubscribers = new Map<string, Unsubscribe>();
  private readonly conflicts = new Map<string, FileConflict>();
  /** path → monotonic counter, bumped per external change so a slow read that a
   *  newer change has superseded is dropped instead of applied out of order. */
  private readonly changeSeq = new Map<string, number>();
  private openPaths: string[] = [];
  private active: string | null = null;
  /** Count of opens and activations, so a restore compares the selection it started from. */
  private selections = 0;

  private readonly listeners = new Set<() => void>();
  private snapshot: EditorStoreSnapshot | null = null;
  private readonly workspace: EditorWorkingDirectory;
  private readonly access: ResolveFileAccess;

  constructor(workspace: EditorWorkingDirectory, access: ResolveFileAccess) {
    this.workspace = workspace;
    this.access = access;
  }

  /**
   * Open one or more files (no-op for already-open paths) and activate the last
   * requested one. Unreadable paths are skipped, and the call rejects with the
   * read error for the last requested path when that path is unreadable. Uses a
   * matching file from `read` without reading its path again.
   */
  async open(pathOrPaths: string | string[], read: readonly File[] = []): Promise<void> {
    const paths = Array.isArray(pathOrPaths) ? pathOrPaths : [pathOrPaths];
    this.selections += 1;
    const failures = await this.load(paths, read);
    const requested = paths[paths.length - 1];
    if (requested !== undefined && this.handles.has(requested)) {
      this.active = requested;
    } else if (this.active === null) {
      this.active = this.openPaths[this.openPaths.length - 1] ?? null;
    }
    this.notify();
    if (requested !== undefined && failures.has(requested)) {
      throw failures.get(requested);
    }
  }

  /**
   * Open the files persisted by an earlier session and activate `activePath`.
   * A file opened or activated while the persisted files were read stays
   * active, so a link followed during restoration shows its own file.
   */
  async restore(paths: string[], activePath: string | null): Promise<void> {
    const selection = this.selections;
    await this.load(paths, []);
    if (this.selections === selection) {
      this.active =
        activePath !== null && this.handles.has(activePath)
          ? activePath
          : (this.active ?? this.openPaths[this.openPaths.length - 1] ?? null);
    }
    this.notify();
  }

  /**
   * Reads and adds handles for the paths not open yet, without activating one.
   * Returns the read error of each path that could not be read.
   */
  private async load(
    paths: readonly string[],
    read: readonly File[],
  ): Promise<ReadonlyMap<string, unknown>> {
    const toOpen = paths.filter((path) => !this.handles.has(path));
    const readFiles = new Map(read.map((file) => [file.path, file]));

    const reads = await Promise.allSettled(
      toOpen.map(async (path) => {
        const [file, access] = await Promise.all([
          readFiles.get(path) ?? this.workspace.read({ path }),
          this.access(path),
        ]);
        return { path, file, access };
      }),
    );
    const failures = new Map<string, unknown>();
    for (const [index, read] of reads.entries()) {
      if (read.status !== 'fulfilled') {
        failures.set(toOpen[index]!, read.reason);
        continue;
      }
      const { path, file, access } = read.value;
      if (this.handles.has(path)) {
        continue; // a concurrent open() of the same path won the race
      }
      const handle = new EditableFileHandle(path, textContents(file.contents), access);
      this.handles.set(path, handle);
      this.baselines.set(path, file.hash);
      this.openPaths.push(path);
      this.unsubscribers.set(path, this.subscribeToPath(path));
    }
    return failures;
  }

  close(path: string): void {
    this.unsubscribers.get(path)?.();
    this.unsubscribers.delete(path);
    this.conflicts.delete(path);
    this.baselines.delete(path);
    this.changeSeq.delete(path);
    this.handles.get(path)?.destroy();
    this.handles.delete(path);

    const idx = this.openPaths.indexOf(path);
    if (idx !== -1) {
      this.openPaths.splice(idx, 1);
    }
    if (this.active === path) {
      this.active = this.openPaths[Math.min(idx, this.openPaths.length - 1)] ?? null;
    }
    this.notify();
  }

  /**
   * Returns the open file's buffer or the saved text of a closed file.
   * Returns `null` when the file does not exist.
   */
  async contentsOf(path: string): Promise<EditorText | null> {
    const handle = this.handles.get(path);
    if (handle !== undefined) {
      return { text: handle.getContents(), file: null };
    }
    try {
      const file = await this.workspace.read({ path });
      return { text: textContents(file.contents), file };
    } catch (error) {
      if (FileNotFoundError.is(error)) {
        return null;
      }
      throw error;
    }
  }

  get activePath(): string | null {
    return this.active;
  }

  /** Whether any open file has unsaved edits (drives the unload warning). */
  hasUnsavedChanges(): boolean {
    for (const handle of this.handles.values()) {
      if (handle.hasUnsavedChanges) {
        return true;
      }
    }
    return false;
  }

  setActivePath(path: string | null): void {
    this.selections += 1;
    if (this.active !== path) {
      this.active = path;
      this.notify();
    }
  }

  /**
   * Persist the given buffers. Throws {@link ReadOnlyFileError} for a file the
   * editor may not save. Blocked for a file with a pending conflict
   * unless `force` (the {@link keepLocal} path). A stale write (the file changed
   * on disk since we last synced) becomes a conflict rather than an error.
   */
  async save(paths: string[], options?: { force?: boolean }): Promise<void> {
    const force = options?.force ?? false;
    for (const path of paths) {
      const access = this.handles.get(path)?.access;
      if (access !== undefined && access.type !== 'writable') {
        throw new ReadOnlyFileError(path, access);
      }
      if (this.conflicts.has(path) && !force) {
        throw new Error(`Cannot save "${path}": resolve the conflict first.`);
      }
    }
    await Promise.all(paths.map((path) => this.saveOne(path, force)));
  }

  acceptRemote(path: string): void {
    const conflict = this.conflicts.get(path);
    if (!conflict) {
      return;
    }
    if (conflict.type === 'deleted') {
      this.close(path);
      return;
    }
    const handle = this.handles.get(path);
    if (handle) {
      handle.resetToContents(conflict.theirContents);
      handle.markSaved();
      this.baselines.set(path, hashFileContents({ string: conflict.theirContents }));
    }
    this.conflicts.delete(path);
    this.notify();
  }

  async keepLocal(path: string): Promise<void> {
    if (!this.conflicts.has(path)) {
      return;
    }
    // Force-overwrite disk with our buffer (recreating the file if it was
    // deleted). `saveOne` clears the conflict on success and leaves it intact on
    // failure, so the banner and buffer survive a failed write.
    await this.save([path], { force: true });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): EditorStoreSnapshot {
    this.snapshot ??= {
      openPaths: [...this.openPaths],
      activePath: this.active,
      handles: new Map(this.handles),
      conflicts: new Map(this.conflicts),
    };
    return this.snapshot;
  }

  destroy(): void {
    for (const unsubscribe of this.unsubscribers.values()) {
      unsubscribe();
    }
    for (const handle of this.handles.values()) {
      handle.destroy();
    }
    this.unsubscribers.clear();
    this.handles.clear();
    this.baselines.clear();
    this.conflicts.clear();
    this.changeSeq.clear();
    this.openPaths = [];
    this.active = null;
    this.listeners.clear();
    this.snapshot = null;
  }

  private async saveOne(path: string, force: boolean): Promise<void> {
    const handle = this.handles.get(path);
    if (!handle) {
      return;
    }
    const contents = { string: handle.getContents() };
    const hash = hashFileContents(contents);
    const previousBaseline = this.baselines.get(path) ?? null;
    const condition: Condition =
      force || previousBaseline === null ? { always: {} } : { ifMatch: previousBaseline };

    // Advance the baseline up front so our own write echoing back through the
    // watcher is recognised as ours; revert if the write fails.
    this.baselines.set(path, hash);
    try {
      await this.workspace.write({ path, contents, condition, hash });
      // Only mark saved if the buffer wasn't edited again while the write was in
      // flight; otherwise it stays dirty (the baseline now matches disk, so the
      // next save's CAS is still correct).
      if (handle.getContents() === contents.string) {
        handle.markSaved();
      }
      if (this.conflicts.delete(path)) {
        this.notify();
      }
    } catch (error) {
      if (previousBaseline === null) {
        this.baselines.delete(path);
      } else {
        this.baselines.set(path, previousBaseline);
      }
      if (StaleContentError.is(error)) {
        await this.raiseModifiedOrDeleted(path);
        return;
      }
      throw error;
    }
  }

  /**
   * Subscribe to external changes for a single open file. The path is a literal,
   * not a glob — a frame's stored path can carry glob metacharacters (e.g. a
   * partitioned frame's `{ServiceName}` directory) that would throw or mis-match
   * if passed as a pattern — so we subscribe broadly and match the exact path.
   */
  private subscribeToPath(path: string): Unsubscribe {
    return this.workspace.subscribe({ patterns: ['**'] }, (changes) => {
      const mine = changes.filter((change) => change.path === path);
      if (mine.length > 0) {
        void this.onExternalChange(path, mine);
      }
    });
  }

  private async onExternalChange(path: string, changes: FileChange[]): Promise<void> {
    const handle = this.handles.get(path);
    if (!handle) {
      return;
    }
    if (changes.some((change) => change.next === null)) {
      this.handleDeleted(path, handle);
      return;
    }
    const seq = (this.changeSeq.get(path) ?? 0) + 1;
    this.changeSeq.set(path, seq);
    let hash: string;
    let contents: string;
    try {
      const file = await this.workspace.read({ path });
      hash = file.hash;
      contents = textContents(file.contents);
    } catch (error) {
      if (FileNotFoundError.is(error)) {
        this.handleDeleted(path, handle);
      }
      // Other (transient) read failures: leave the baseline untouched so the
      // next change retries.
      return;
    }
    if (this.changeSeq.get(path) !== seq) {
      return; // a newer external change started while this read was in flight
    }
    if (hash === this.baselines.get(path)) {
      return; // our own save echoing back
    }
    if (handle.hasUnsavedChanges) {
      this.conflicts.set(path, { type: 'modified', theirContents: contents });
      this.notify();
      return;
    }
    handle.resetToContents(contents);
    handle.markSaved();
    this.baselines.set(path, hash);
    this.conflicts.delete(path);
    this.notify();
  }

  private handleDeleted(path: string, handle: EditableFileHandle): void {
    if (handle.hasUnsavedChanges) {
      this.conflicts.set(path, { type: 'deleted' });
      this.notify();
    } else {
      this.close(path);
    }
  }

  /** Re-read disk after a stale write to classify the conflict. */
  private async raiseModifiedOrDeleted(path: string): Promise<void> {
    try {
      const file = await this.workspace.read({ path });
      this.conflicts.set(path, { type: 'modified', theirContents: textContents(file.contents) });
    } catch (error) {
      if (FileNotFoundError.is(error)) {
        this.conflicts.set(path, { type: 'deleted' });
      }
    }
    this.notify();
  }

  private notify(): void {
    this.snapshot = null;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
