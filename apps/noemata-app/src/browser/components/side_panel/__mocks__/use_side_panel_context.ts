import type { SidePanelContextValue } from '../side_panel_types.ts';

/**
 * Storybook mock for `useSidePanelContext`.
 *
 * Returns a static, no-op implementation suitable for rendering components
 * that depend on the side panel context outside of a real `SidePanelProvider`.
 */
export function useSidePanelContext(): SidePanelContextValue {
  return {
    agent: { close() {}, open() {}, isOpen: false },
    notebook: { close() {}, open() {}, isOpen: false },
    editor: { close() {}, open() {}, isOpen: false },
    debug: { close() {}, open() {}, isOpen: false },
    visible: false,
    fullscreen: false,
    toggleAll: () => {},
    toggleFullscreen: () => {},
    closeAll: () => {},
    lastFocused: null,
    setLastFocused: () => {},
  };
}
