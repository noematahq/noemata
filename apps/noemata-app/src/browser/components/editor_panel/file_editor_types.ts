import type { EditorRevealTarget } from '../../editor/reveal_target.ts';
import type { EditorStore } from './editor_store.ts';

/** A one-shot request to focus the editor for `path` and reveal `target` when set. */
export interface FocusRequest {
  generation: number;
  path: string;
  target?: EditorRevealTarget;
}

/** Public API exposed by `useFileEditorContext()`. */
export interface FileEditorContextValue {
  /** The external store holding open files, the active tab, and conflicts. */
  store: EditorStore;
  /**
   * Open `path` (reading it if not already open), activate its tab, reveal the
   * panel, and focus its editor. Pass `target` to scroll a line or line range
   * into view — e.g. `openFile(path, { line: 24 })` or
   * `openFile(path, { line: 24, endLine: 27 })`. The `openFile` API other
   * surfaces call (e.g. the frame detail page).
   */
  openFile(path: string, target?: EditorRevealTarget): void;
  /**
   * Opens entry `name` in the workflows, resources, or connectors file at
   * `path`. Uses the `.overrides.json` overlay when it defines the entry and
   * the base file otherwise.
   */
  openEntry(path: string, name: string): void;
  /** Activate an already-open tab and focus its editor (clicking a file tab). */
  selectFile(path: string): void;
  /**
   * Close `path`. Closing the last open file also closes the panel, unless
   * the file browser is open.
   */
  closeFile(path: string): void;
  /** Close the active file (backs the close-file shortcut). */
  closeActive(): void;
  /**
   * The pending focus request, set only by an explicit request
   * ({@link openFile} / {@link selectFile}) and cleared once the editor of its
   * path consumes it via {@link onFocused}. `null` means no pending request, so
   * a bare panel (re)mount doesn't steal focus from elsewhere.
   */
  focusRequest: FocusRequest | null;
  /** Marks the pending focus request consumed (called by the editor on focus). */
  onFocused(): void;
  /**
   * Whether the user opened the file browser. The panel shows the browser
   * whenever no file is open, whatever this value is.
   */
  browserOpen: boolean;
  setBrowserOpen(open: boolean): void;
  /** Open the editor panel with the file browser. */
  showBrowser(): void;
}
