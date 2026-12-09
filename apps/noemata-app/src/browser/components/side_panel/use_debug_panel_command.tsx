import { LuBug } from 'react-icons/lu';
import { useSidePanelContext } from './use_side_panel_context.ts';
import { usePanelToggleCommand } from './use_panel_toggle_command.ts';

/** Registers the ⌘B command that toggles the debug side panel. */
export function useDebugPanelCommand(): void {
  const { debug } = useSidePanelContext();
  usePanelToggleCommand({
    id: 'debug:toggle',
    label: 'Toggle debug panel',
    icon: <LuBug />,
    shortcut: { key: 'b', meta: true },
    handle: debug,
  });
}
