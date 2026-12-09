import { useMemo, useState } from 'react';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import { SidePanelContext } from './side_panel_context.ts';
import type { SidePanelContextValue, SidePanelHandle, SidePanelId } from './side_panel_types.ts';
import { useSidePanelHandle } from './use_side_panel_handle.ts';

const AGENT_PANEL_STORAGE_KEY = 'noemata:side-panel-agent:state';
const NOTEBOOK_PANEL_STORAGE_KEY = 'noemata:side-panel-notebook:state';
const EDITOR_PANEL_STORAGE_KEY = 'noemata:side-panel-editor:state';
const DEBUG_PANEL_STORAGE_KEY = 'noemata:side-panel-debug:state';
const STASHED_STORAGE_KEY = 'noemata:side-panel:stashed';

const SIDE_PANEL_IDS: SidePanelId[] = ['agent', 'notebook', 'editor', 'debug'];

/**
 * Which panels may be opened by the "reveal everything" affordances. The agent
 * and notebook need a disk-backed workspace and are gated by their buttons; the
 * editor and debug panels are always available, so they are not listed here.
 */
export interface SidePanelAvailability {
  agent: boolean;
  notebook: boolean;
}

/**
 * Provides `SidePanelContextValue` to the component tree.
 *
 * This is the canonical source of truth for which panels are open.
 * Individual domain contexts (e.g. a future chat provider) delegate
 * their open/close operations here, keeping the side panel state
 * centralised while letting consumers stay unaware of the layout.
 *
 * Per-panel open/close is persisted to `localStorage`, so the user's
 * configuration is restored on the next visit. "Hide all" genuinely closes every
 * panel but stashes the set that was open (also persisted), so "show all"
 * restores exactly that set — while opening a single panel from the closed state
 * opens just that one. Full-screen — the region filling the entire content
 * width — is a single global, transient flag rather than per panel.
 *
 * Place this as the outermost context in `Chrome`, so that all nested
 * providers can read and write the panel state.
 */
export function SidePanelProvider({
  children,
  availability,
}: {
  children: React.ReactNode;
  availability: SidePanelAvailability;
}) {
  const agentPanelHandle = useSidePanelHandle(AGENT_PANEL_STORAGE_KEY);
  const notebookPanelHandle = useSidePanelHandle(NOTEBOOK_PANEL_STORAGE_KEY);
  const editorPanelHandle = useSidePanelHandle(EDITOR_PANEL_STORAGE_KEY);
  const debugPanelHandle = useSidePanelHandle(DEBUG_PANEL_STORAGE_KEY);

  const [stashed, setStashed] = useLocalStorage<SidePanelId[]>(STASHED_STORAGE_KEY, () => []);
  const [fullscreen, setFullscreen] = useState(false);
  const [lastFocused, setLastFocused] = useState<SidePanelId | null>(null);

  const { open: openAgent, close: closeAgent, isOpen: agentOpen } = agentPanelHandle;
  const { open: openNotebook, close: closeNotebook, isOpen: notebookOpen } = notebookPanelHandle;
  const { open: openEditor, close: closeEditor, isOpen: editorOpen } = editorPanelHandle;
  const { open: openDebug, close: closeDebug, isOpen: debugOpen } = debugPanelHandle;

  const contextValue: SidePanelContextValue = useMemo(() => {
    const open: Record<SidePanelId, boolean> = {
      agent: agentOpen,
      notebook: notebookOpen,
      editor: editorOpen,
      debug: debugOpen,
    };
    const openers: Record<SidePanelId, () => void> = {
      agent: openAgent,
      notebook: openNotebook,
      editor: openEditor,
      debug: openDebug,
    };
    const closers: Record<SidePanelId, () => void> = {
      agent: closeAgent,
      notebook: closeNotebook,
      editor: closeEditor,
      debug: closeDebug,
    };
    const anyOpen = agentOpen || notebookOpen || editorOpen || debugOpen;

    // Debug and editor are always available. Workspace or agent access gates the other panels.
    const isAvailable = (id: SidePanelId) => id === 'debug' || id === 'editor' || availability[id];
    const closeEvery = () => SIDE_PANEL_IDS.forEach((id) => closers[id]());
    const openMany = (ids: SidePanelId[]) => ids.filter(isAvailable).forEach((id) => openers[id]());

    // Bring the region back into view: restore the stashed set if there is one,
    // otherwise open every available panel (a cold start). Used when the user
    // reveals or full-screens the panels from a fully-closed state.
    const reveal = () => {
      if (stashed.length > 0) {
        openMany(stashed);
        setStashed([]);
      } else {
        openMany(SIDE_PANEL_IDS);
      }
    };

    const buildHandle = (id: SidePanelId): SidePanelHandle => ({
      isOpen: open[id],
      open: openers[id],
      close: () => {
        closers[id]();
        // Closing the last open panel leaves full screen, so a later reopen
        // starts from the normal split rather than springing back full screen.
        if (!SIDE_PANEL_IDS.some((other) => other !== id && open[other])) {
          setFullscreen(false);
        }
      },
    });

    return {
      agent: buildHandle('agent'),
      notebook: buildHandle('notebook'),
      editor: buildHandle('editor'),
      debug: buildHandle('debug'),
      visible: anyOpen,
      fullscreen: fullscreen && anyOpen,
      toggleAll: () => {
        if (anyOpen) {
          // Hide: stash the open set (so "show all" restores it) and close all.
          setStashed(SIDE_PANEL_IDS.filter((id) => open[id]));
          closeEvery();
          setFullscreen(false);
        } else {
          reveal();
        }
      },
      toggleFullscreen: () => {
        if (fullscreen) {
          setFullscreen(false);
          return;
        }
        // Entering full screen must have something to show.
        if (!anyOpen) {
          reveal();
        }
        setFullscreen(true);
      },
      closeAll: () => {
        closeEvery();
        setStashed([]);
        setFullscreen(false);
      },
      lastFocused,
      setLastFocused,
    };
  }, [
    agentOpen,
    notebookOpen,
    editorOpen,
    debugOpen,
    stashed,
    fullscreen,
    lastFocused,
    availability,
    openAgent,
    closeAgent,
    openNotebook,
    closeNotebook,
    openEditor,
    closeEditor,
    openDebug,
    closeDebug,
    setStashed,
  ]);

  return <SidePanelContext.Provider value={contextValue}>{children}</SidePanelContext.Provider>;
}
