import { LuFolderCode } from 'react-icons/lu';
import { useSidePanelContext } from './use_side_panel_context.ts';
import { usePanelToggleCommand } from './use_panel_toggle_command.ts';

/**
 * Registers the ⌘E command that toggles the file editor side panel.
 */
export function useEditorPanelCommand(): void {
  const { editor } = useSidePanelContext();
  usePanelToggleCommand({
    id: 'editor:toggle',
    label: 'Toggle file editor panel',
    icon: <LuFolderCode />,
    shortcut: { key: 'e', meta: true },
    handle: editor,
  });
}
