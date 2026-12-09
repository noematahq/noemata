import { useEffect, useRef } from 'react';
import { LuMaximize2 } from 'react-icons/lu';
import { useCommandContext } from '../command/use_command_context.ts';
import { useSidePanelContext } from './use_side_panel_context.ts';

/**
 * Registers the ⌘⇧F command that toggles full screen for the whole side region
 * (all panels at once). ⌘⇧F collides with neither browser find nor the macOS
 * Ctrl+F caret binding, so the command is registered once and gated with
 * `enabled()` to the region being visible — with nothing shown the chord falls
 * through instead of being toggled in and out of the store. `allowInEditable`
 * lets it fire while the user is typing in a panel. Context state is read through
 * a ref so the single registration stays current.
 */
export function useFullscreenPanelCommand(): void {
  const { registerCommand } = useCommandContext();
  const { toggleFullscreen, visible } = useSidePanelContext();

  const stateRef = useRef({ toggleFullscreen, visible });
  useEffect(() => {
    stateRef.current = { toggleFullscreen, visible };
  });

  useEffect(() => {
    return registerCommand({
      id: 'panel:toggle-fullscreen',
      label: 'Toggle full-screen panels',
      icon: <LuMaximize2 />,
      shortcut: { key: 'f', meta: true, shift: true },
      allowInEditable: true,
      enabled: () => stateRef.current.visible,
      execute: () => stateRef.current.toggleFullscreen(),
    });
  }, [registerCommand]);
}
