import { useEffect, useRef } from 'react';
import { LuX } from 'react-icons/lu';
import { useCommandContext } from '../command/use_command_context.ts';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import { useFileEditorContext } from './use_file_editor_context.ts';

/**
 * Registers the ⌥⌘W command that closes the active file in the editor panel —
 * closing the whole panel when it was the last open file. ⌥⌘W (not ⌘⇧W, which
 * is the browser's reserved Close-Window) so the page can actually intercept it.
 * `allowInEditable` lets it fire while the user is typing in Monaco; `enabled`
 * gates it to when the panel is open with a file. State is read through a ref so
 * the single registration stays current.
 */
export function useCloseFileCommand(): void {
  const { registerCommand } = useCommandContext();
  const { editor } = useSidePanelContext();
  const fileEditor = useFileEditorContext();

  const stateRef = useRef({ editor, fileEditor });
  useEffect(() => {
    stateRef.current = { editor, fileEditor };
  });

  useEffect(() => {
    return registerCommand({
      id: 'editor:close-file',
      label: 'Close file',
      icon: <LuX />,
      shortcut: { key: 'w', meta: true, alt: true },
      allowInEditable: true,
      enabled: () => {
        const { editor: editorHandle, fileEditor: fileEditorContext } = stateRef.current;
        return editorHandle.isOpen && fileEditorContext.store.getSnapshot().activePath !== null;
      },
      execute: () => {
        stateRef.current.fileEditor.closeActive();
      },
    });
  }, [registerCommand]);
}
