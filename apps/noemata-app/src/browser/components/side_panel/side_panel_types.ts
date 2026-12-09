export type SidePanelId = 'agent' | 'notebook' | 'editor' | 'debug';

/** A panel's open/close state, persisted independently per panel. */
export interface PanelOpenState {
  isOpen: boolean;
  /** Open the panel; reveals the side region if it was collapsed. */
  open(): void;
  close(): void;
}

/**
 * A single panel's handle. Full-screen is no longer per-panel — it is a global
 * mode covering the whole side region (see {@link SidePanelContextValue}) — so a
 * handle is just its open/close state.
 */
export type SidePanelHandle = PanelOpenState;

/** Public API exposed by `useSidePanelContext()`. */
export interface SidePanelContextValue {
  agent: SidePanelHandle;
  notebook: SidePanelHandle;
  editor: SidePanelHandle;
  debug: SidePanelHandle;
  /** Closes every panel, clears the stashed set, and exits full screen. */
  closeAll(): void;
  /** True while the side region is shown (i.e. any panel is open). */
  visible: boolean;
  /** True while the side region fills the whole content area (all panels). */
  fullscreen: boolean;
  /**
   * Hide every panel if any are shown — closing them but stashing the set so a
   * later call restores exactly it. Otherwise reveal: restore the stashed set, or
   * open every available panel when there is nothing stashed (a cold start).
   * Opening a single panel from the closed state opens just that one, not the
   * stash.
   */
  toggleAll(): void;
  /**
   * Toggle full-screen for the whole side region. Entering reveals the region
   * (restoring the stash, or opening every available panel, if nothing was open);
   * exiting returns to the normal split.
   */
  toggleFullscreen(): void;
  /**
   * The panel that most recently held focus, sticky until another panel takes it
   * (it is not cleared when focus leaves the panels). Drives each panel header's
   * gradient accent. Null until a panel is first focused.
   */
  lastFocused: SidePanelId | null;
  /** Record that a panel gained focus. */
  setLastFocused(id: SidePanelId): void;
}
