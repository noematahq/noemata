import { LuNotebookPen } from 'react-icons/lu';
import { useSidePanelContext } from './use_side_panel_context.ts';
import { usePanelToggleCommand } from './use_panel_toggle_command.ts';

/**
 * Registers the ⌘J command that toggles the notebook side panel, only while the
 * notebook is `available` — the panel persists files, so it must not be
 * reachable on a read-only workspace (where the top-bar button is also hidden).
 */
export function useNotebookPanelCommand(available: boolean): void {
  const { notebook } = useSidePanelContext();
  usePanelToggleCommand({
    id: 'notebook:toggle',
    label: 'Toggle notebook panel',
    icon: <LuNotebookPen />,
    shortcut: { key: 'j', meta: true },
    handle: notebook,
    available,
  });
}
