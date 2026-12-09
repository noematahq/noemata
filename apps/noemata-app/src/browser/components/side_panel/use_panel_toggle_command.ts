import { useEffect, useRef, type ReactNode } from 'react';
import { useCommandContext } from '../command/use_command_context.ts';
import type { Shortcut } from '../command/command_types.ts';
import type { SidePanelHandle } from './side_panel_types.ts';

export interface PanelToggleCommandOptions {
  id: string;
  label: string;
  icon: ReactNode;
  shortcut: Shortcut;
  /** The panel handle to toggle; read through a ref so registration is stable. */
  handle: SidePanelHandle;
  /**
   * When false the command and its shortcut are not registered (e.g. a panel
   * that needs a writable workspace). Defaults to true.
   */
  available?: boolean;
}

/**
 * Registers a command that toggles a side panel open/closed via its keyboard
 * shortcut — the shared shape behind the agent (⌘L), notebook (⌘J), and editor
 * (⌘E) toggles. The handle and static config are read through refs so the
 * command is registered once (not re-registered as the handle's identity
 * changes on every open/close), and re-registered only when `available` flips.
 */
export function usePanelToggleCommand({
  id,
  label,
  icon,
  shortcut,
  handle,
  available = true,
}: PanelToggleCommandOptions): void {
  const { registerCommand } = useCommandContext();

  const configRef = useRef({ id, label, icon, shortcut, handle });
  useEffect(() => {
    configRef.current = { id, label, icon, shortcut, handle };
  });

  useEffect(() => {
    if (!available) {
      return undefined;
    }
    const config = configRef.current;
    return registerCommand({
      id: config.id,
      label: config.label,
      icon: config.icon,
      shortcut: config.shortcut,
      // A side-panel toggle is a window-level action: it should fire even while
      // the user is typing in an input or the editor (paired with the Monaco
      // passthrough that keeps Monaco from swallowing the chord first).
      allowInEditable: true,
      execute: () => {
        const { handle: current } = configRef.current;
        if (current.isOpen) {
          current.close();
        } else {
          current.open();
        }
      },
    });
  }, [registerCommand, available]);
}
