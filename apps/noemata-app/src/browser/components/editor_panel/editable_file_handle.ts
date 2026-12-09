import * as Y from 'yjs';
import type { FileAccess } from './file_access.ts';

/** Yjs text path the Monaco binding (`useYjsDoc`) reads/writes by default. */
const TEXT_ROOT = 'root';

/**
 * One open file's edit buffer: a {@link Y.Doc} whose `root` text the Monaco
 * `Editor` binds to, plus an `unsaved` flag tracking whether that text has
 * diverged from the last-saved contents.
 *
 * The handle knows nothing about the workspace, hashes, or conflicts — the
 * {@link EditorStore} drives those. It only owns the document and the dirty
 * flag, and exposes the text for saving and a way to replace it wholesale
 * (accepting an external version). Dirtiness is content-based: it compares the
 * buffer against the last-saved text, so editing and then undoing back to that
 * text (or retyping it) clears the unsaved marker.
 */
export class EditableFileHandle {
  readonly path: string;
  /** Whether the editor may save this file, resolved when the file opened. */
  readonly access: FileAccess;
  readonly doc: Y.Doc;
  private readonly text: Y.Text;
  /** The contents as of the last save/reset — the baseline dirtiness compares against. */
  private savedContents: string;
  private unsaved = false;
  private suppressDocUpdate = false;
  private readonly listeners = new Set<() => void>();

  constructor(path: string, initialContents: string, access: FileAccess) {
    this.path = path;
    this.access = access;
    this.savedContents = initialContents;
    this.doc = new Y.Doc();
    this.text = this.doc.getText(TEXT_ROOT);
    if (initialContents.length > 0) {
      this.text.insert(0, initialContents);
    }
    this.doc.on('update', this.onDocUpdate);
  }

  /** The buffer has unsaved edits relative to the last-saved contents. */
  get hasUnsavedChanges(): boolean {
    return this.unsaved;
  }

  /** Subscribe to dirty-flag changes (drives the tab's unsaved marker). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The current buffer text. */
  getContents(): string {
    return this.text.toString();
  }

  /** Mark the buffer as in sync with disk (after a successful save or reset). */
  markSaved(): void {
    this.savedContents = this.getContents();
    if (this.unsaved) {
      this.unsaved = false;
      this.emit();
    }
  }

  /**
   * Replace the buffer with `contents` wholesale — used when adopting an
   * external version. The replacement is mapped into the bound Monaco model by
   * `useYjsDoc`, preserving the caret where it can. Leaves the `unsaved` flag
   * to the caller (which marks saved when the new text matches disk).
   */
  resetToContents(contents: string): void {
    this.suppressDocUpdate = true;
    try {
      this.doc.transact(() => {
        this.text.delete(0, this.text.length);
        if (contents.length > 0) {
          this.text.insert(0, contents);
        }
      });
    } finally {
      this.suppressDocUpdate = false;
    }
  }

  destroy(): void {
    this.doc.off('update', this.onDocUpdate);
    this.doc.destroy();
    this.listeners.clear();
  }

  private readonly onDocUpdate = () => {
    if (this.suppressDocUpdate) {
      return;
    }
    // Content-based: an edit back to the saved text clears the marker again.
    const unsaved = this.getContents() !== this.savedContents;
    if (unsaved !== this.unsaved) {
      this.unsaved = unsaved;
      this.emit();
    }
  };

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
