import { LuBot } from 'react-icons/lu';
import { useSidePanelContext } from './use_side_panel_context.ts';
import { usePanelToggleCommand } from './use_panel_toggle_command.ts';

/** Registers the ⌘L command that toggles the agent side panel. */
export function useAgentPanelCommand(): void {
  const { agent } = useSidePanelContext();
  usePanelToggleCommand({
    id: 'agent:toggle',
    label: 'Toggle agent panel',
    icon: <LuBot />,
    shortcut: { key: 'l', meta: true },
    handle: agent,
  });
}
