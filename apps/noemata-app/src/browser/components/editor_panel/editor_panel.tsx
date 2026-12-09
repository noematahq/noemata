import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import { useAttachIssues } from '../../pages/workspace/use_attach_issues.ts';
import { useRevealIssue } from '../../pages/workspace/use_reveal_issue.ts';
import { useWorkspaceDraft } from '../../pages/workspace/use_workspace_draft.ts';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import { DEFAULT_BROWSER_SHARE } from './editor_panel_layout.ts';
import { EditorPanelView } from './editor_panel_view.tsx';
import { FileBrowser } from './file_browser.tsx';
import { notifySaveFailed } from './notify_save_failed.ts';
import { useFileEditorContext } from './use_file_editor_context.ts';

const BROWSER_SHARE_KEY = 'noemata:editor:browser-share';

/**
 * Container for the editor side panel: subscribes to the {@link EditorStore}
 * (owned by `FileEditorProvider`) and wires it to the presentational
 * {@link EditorPanelView} — tab selection, manual save (⌘S), conflict
 * resolution, the file browser, the active file's validation findings from
 * the workspace draft, and whether a managed file's overlay exists. The browser's open folders last while the panel
 * is mounted. Saves are blocked while a conflict is pending (the banner is up).
 */
export function EditorPanel() {
  const {
    store,
    openFile,
    selectFile,
    closeFile,
    focusRequest,
    onFocused,
    browserOpen,
    setBrowserOpen,
  } = useFileEditorContext();
  const [storedBrowserShare, setBrowserShare] = useLocalStorage<unknown>(
    BROWSER_SHARE_KEY,
    () => DEFAULT_BROWSER_SHARE,
  );
  const browserShare =
    typeof storedBrowserShare === 'number' && storedBrowserShare > 0 && storedBrowserShare < 1
      ? storedBrowserShare
      : DEFAULT_BROWSER_SHARE;
  // The browser's open folders, or `null` before the user opened or closed one.
  const [expanded, setExpanded] = useState<readonly string[] | null>(null);
  const { editor, lastFocused } = useSidePanelContext();

  const snapshot = useSyncExternalStore(
    useCallback((onChange) => store.subscribe(onChange), [store]),
    useCallback(() => store.getSnapshot(), [store]),
  );
  const { activePath } = snapshot;
  const activeAccess = activePath === null ? undefined : snapshot.handles.get(activePath)?.access;
  const overlayPath = activeAccess?.type === 'managed' ? activeAccess.overlayPath : null;
  const [existingOverlay, setExistingOverlay] = useState<string | null>(null);
  useEffect(() => {
    if (overlayPath === null) {
      return;
    }
    let current = true;
    void store.contentsOf(overlayPath).then(
      (contents) => {
        if (current) {
          setExistingOverlay(contents === null ? null : overlayPath);
        }
      },
      () => {
        // A failed read leaves the link hidden.
      },
    );
    return () => {
      current = false;
    };
  }, [overlayPath, store]);

  const revealFolder = useCallback(
    (path: string) => {
      const segments = path.split('/');
      const ancestors = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
      setExpanded((previous) => [...new Set([...(previous ?? []), ...ancestors])]);
      setBrowserOpen(true);
    },
    [setBrowserOpen],
  );
  // Only the editor of the requested file consumes a focus request. The request
  // can arrive before its file becomes the active tab.
  const focus = focusRequest !== null && focusRequest.path === activePath ? focusRequest : null;
  const { issues } = useWorkspaceDraft();
  const findings = useMemo(
    () => issues.filter((issue) => issue.path === activePath),
    [activePath, issues],
  );
  const revealIssue = useRevealIssue();
  const attachIssues = useAttachIssues();

  const onSave = useCallback(() => {
    if (!activePath || store.getSnapshot().conflicts.has(activePath)) {
      return;
    }
    void store.save([activePath]).catch(() => notifySaveFailed());
  }, [activePath, store]);

  const onAcceptRemote = useCallback(() => {
    if (activePath) {
      store.acceptRemote(activePath);
    }
  }, [activePath, store]);

  const onKeepLocal = useCallback(() => {
    if (!activePath) {
      return;
    }
    void store.keepLocal(activePath).catch(() => notifySaveFailed());
  }, [activePath, store]);

  return (
    <EditorPanelView
      openPaths={snapshot.openPaths}
      activePath={activePath}
      handles={snapshot.handles}
      conflicts={snapshot.conflicts}
      onSelect={selectFile}
      onClose={closeFile}
      onSave={onSave}
      onAcceptRemote={onAcceptRemote}
      onKeepLocal={onKeepLocal}
      focusGeneration={focus?.generation}
      focusTarget={focus?.target}
      onFocused={onFocused}
      onClosePanel={editor.close}
      active={lastFocused === 'editor'}
      findings={findings}
      onRevealFinding={revealIssue}
      onAttachFindings={attachIssues}
      browserOpen={browserOpen}
      onBrowserOpenChange={setBrowserOpen}
      browserShare={browserShare}
      onBrowserShareChange={setBrowserShare}
      overlayExists={overlayPath !== null && existingOverlay === overlayPath}
      onRevealFolder={revealFolder}
      onOpenFile={openFile}
      browser={
        <FileBrowser
          activePath={activePath}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onOpen={openFile}
        />
      }
    />
  );
}
