import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { File } from '@noemata/cwd/file_system';
import type { ResolvedFileTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import type { EditorRevealTarget } from '../../editor/reveal_target.ts';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import { CloseConfirmDialog } from './close_confirm_dialog.tsx';
import { EditorStore } from './editor_store.ts';
import { locateEntry } from './entry_location.ts';
import { createFileAccess } from './file_access.ts';
import { notifyOpenFailed } from './notify_open_failed.ts';
import { notifySaveFailed } from './notify_save_failed.ts';
import { FileEditorContext } from './file_editor_context.ts';
import type { FileEditorContextValue, FocusRequest } from './file_editor_types.ts';
import { useFileLinkInterceptor } from './use_file_link_interceptor.ts';

const OPEN_FILES_KEY = 'noemata:editor:open-files';
const BROWSER_OPEN_KEY = 'noemata:editor:browser-open';

interface StoredOpenFiles {
  openPaths: string[];
  activePath: string | null;
}

function emptyStoredOpenFiles(): StoredOpenFiles {
  return { openPaths: [], activePath: null };
}

/**
 * Coerce a persisted value to a well-formed {@link StoredOpenFiles}. localStorage
 * is only parse-checked, not shape-checked, so a corrupted, manually-edited, or
 * cross-version value must not crash the mount or open garbage paths.
 */
function sanitizeStoredOpenFiles(value: unknown): StoredOpenFiles {
  if (value === null || typeof value !== 'object') {
    return emptyStoredOpenFiles();
  }
  const record = value as Record<string, unknown>;
  return {
    openPaths: Array.isArray(record.openPaths)
      ? record.openPaths.filter((path): path is string => typeof path === 'string')
      : [],
    activePath: typeof record.activePath === 'string' ? record.activePath : null,
  };
}

/**
 * Owns the {@link EditorStore} for the editor side panel and exposes the
 * `openFile` API. Panel open/close delegates to {@link useSidePanelContext} so
 * the side panel reasons about all its slots centrally; the set of open files,
 * the active tab, and whether the file browser is open persist to
 * localStorage and restore on mount.
 *
 * Must be rendered inside `SidePanelProvider` and `WorkspaceProvider`.
 */
export function FileEditorProvider({ children }: { children: React.ReactNode }) {
  const { workingDirectory, directory, frameStore } = useWorkspaceContext();
  const { editor } = useSidePanelContext();
  const [stored, setStored] = useLocalStorage<StoredOpenFiles>(
    OPEN_FILES_KEY,
    emptyStoredOpenFiles,
  );
  const [storedBrowserOpen, setStoredBrowserOpen] = useLocalStorage<unknown>(
    BROWSER_OPEN_KEY,
    () => false,
  );
  const browserOpen = storedBrowserOpen === true;
  const setBrowserOpen = useCallback(
    (open: boolean) => setStoredBrowserOpen(open),
    [setStoredBrowserOpen],
  );
  const showBrowser = useCallback(() => {
    setStoredBrowserOpen(true);
    editor.open();
  }, [editor, setStoredBrowserOpen]);

  const store = useMemo(
    () => new EditorStore(workingDirectory, createFileAccess(directory, frameStore)),
    [workingDirectory, directory, frameStore],
  );
  // A one-shot focus request: set only by an explicit open / reveal / tab
  // select, and cleared once the editor focuses (consumeFocus). Keeping it a
  // pending token — rather than an always-defined counter — is what stops a bare
  // panel (re)mount from stealing focus from the notebook or another editor.
  const genCounterRef = useRef(0);
  const [pendingFocus, setPendingFocus] = useState<FocusRequest | null>(null);
  const requestFocus = useCallback((path: string, target?: EditorRevealTarget) => {
    genCounterRef.current += 1;
    setPendingFocus({ generation: genCounterRef.current, path, target });
  }, []);
  const consumeFocus = useCallback(() => setPendingFocus(null), []);
  // Path of a dirty file awaiting a save/discard/cancel decision, or null.
  const [pendingClose, setPendingClose] = useState<string | null>(null);

  // Persist the open set + active tab as the store changes.
  const setStoredRef = useRef(setStored);
  useEffect(() => {
    setStoredRef.current = setStored;
  });
  useEffect(
    () =>
      store.subscribe(() => {
        const snapshot = store.getSnapshot();
        setStoredRef.current({
          openPaths: [...snapshot.openPaths],
          activePath: snapshot.activePath,
        });
      }),
    [store],
  );

  // Restore the persisted files once per store, and dispose it on unmount. The
  // initial value is captured by ref so our own persistence writes don't re-open.
  const initialRef = useRef(stored);
  useEffect(() => {
    const { openPaths, activePath } = sanitizeStoredOpenFiles(initialRef.current);
    if (openPaths.length > 0) {
      void store.restore(openPaths, activePath);
    }
    return () => {
      store.destroy();
    };
  }, [store]);

  // Warn before leaving while any open file has unsaved edits — the buffers
  // live only in memory, so an unload would lose them. The listener reads live
  // store state when it fires, so it needn't react to per-keystroke dirtiness.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (store.hasUnsavedChanges()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [store]);

  // A file that can't be read raises a toast. The panel closes again when this
  // call opened it and no file is open.
  const show = useCallback(
    (path: string, target: EditorRevealTarget | undefined, read: readonly File[]) => {
      const wasOpen = editor.isOpen;
      editor.open();
      requestFocus(path, target);
      store.open(path, read).catch((error: unknown) => {
        notifyOpenFailed(path, error);
        if (!wasOpen && store.getSnapshot().openPaths.length === 0) {
          editor.close();
        }
      });
    },
    [editor, store, requestFocus],
  );
  const openFile = useCallback(
    (path: string, target?: EditorRevealTarget) => show(path, target, []),
    [show],
  );

  // The files read to locate the entry are handed to the store, so opening the
  // chosen file does not read it again.
  const openEntry = useCallback(
    (path: string, name: string) => {
      const read: File[] = [];
      const readText = async (candidate: string) => {
        const contents = await store.contentsOf(candidate);
        if (contents?.file) {
          read.push(contents.file);
        }
        return contents === null ? null : contents.text;
      };
      void locateEntry(path, name, readText).then(
        (location) => show(location.path, location.target ?? undefined, read),
        () => show(path, undefined, read),
      );
    },
    [store, show],
  );

  // Clicking a file tab is an explicit "edit this file" action, so it activates
  // the tab and focuses its editor — unlike a bare panel (re)mount.
  const selectFile = useCallback(
    (path: string) => {
      store.setActivePath(path);
      requestFocus(path);
    },
    [store, requestFocus],
  );

  // Close the tab and, when it was the last one and the browser is closed, the whole panel.
  const performClose = useCallback(
    (path: string) => {
      store.close(path);
      if (store.getSnapshot().openPaths.length === 0 && !browserOpen) {
        editor.close();
      }
    },
    [store, editor, browserOpen],
  );

  // Closing a file with unsaved edits asks first; a clean file closes outright.
  const closeFile = useCallback(
    (path: string) => {
      if (store.getSnapshot().handles.get(path)?.hasUnsavedChanges) {
        setPendingClose(path);
      } else {
        performClose(path);
      }
    },
    [store, performClose],
  );

  const closeActive = useCallback(() => {
    const active = store.getSnapshot().activePath;
    if (active) {
      closeFile(active);
    }
  }, [store, closeFile]);

  const confirmSave = useCallback(() => {
    const path = pendingClose;
    setPendingClose(null);
    if (!path) {
      return;
    }
    void store
      .save([path])
      .then(() => {
        // A stale write becomes a conflict — the save resolves without throwing,
        // so check before closing, or we'd discard the buffer and the conflict
        // banner the user never saw.
        if (!store.getSnapshot().conflicts.has(path)) {
          performClose(path);
        }
      })
      .catch(() => notifySaveFailed('It stays open — resolve the conflict or try again.'));
  }, [pendingClose, store, performClose]);

  const confirmDiscard = useCallback(() => {
    const path = pendingClose;
    setPendingClose(null);
    if (path) {
      performClose(path);
    }
  }, [pendingClose, performClose]);

  const cancelClose = useCallback(() => setPendingClose(null), []);

  useFileLinkInterceptor(
    useCallback(
      ({ path, entry }: ResolvedFileTarget['file']) => {
        if (entry === null) {
          openFile(path);
        } else {
          openEntry(path, entry);
        }
      },
      [openFile, openEntry],
    ),
  );

  const value = useMemo<FileEditorContextValue>(
    () => ({
      store,
      openFile,
      openEntry,
      selectFile,
      closeFile,
      closeActive,
      focusRequest: pendingFocus,
      onFocused: consumeFocus,
      browserOpen,
      setBrowserOpen,
      showBrowser,
    }),
    [
      store,
      openFile,
      openEntry,
      selectFile,
      closeFile,
      closeActive,
      pendingFocus,
      consumeFocus,
      browserOpen,
      setBrowserOpen,
      showBrowser,
    ],
  );

  return (
    <FileEditorContext.Provider value={value}>
      {children}
      <CloseConfirmDialog
        fileName={pendingClose === null ? null : (pendingClose.split('/').pop() ?? pendingClose)}
        onSave={confirmSave}
        onDiscard={confirmDiscard}
        onCancel={cancelClose}
      />
    </FileEditorContext.Provider>
  );
}
