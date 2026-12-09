import { useCallback } from 'react';
import { useFileEditorContext } from '../../components/editor_panel/use_file_editor_context.ts';
import { jsonPointerTarget } from '../../editor/json_pointer_target.ts';
import type { EditorRevealTarget } from '../../editor/reveal_target.ts';
import type { PublishIssue } from './publish_types.ts';

/**
 * Returns a function that opens a finding's file in the editor at its
 * location. The location is resolved against the editor buffer when the file
 * is open, or against the saved file otherwise. If the location does not
 * resolve, the file opens at its start.
 */
export function useRevealIssue(): (issue: PublishIssue) => void {
  const { store, openFile } = useFileEditorContext();
  return useCallback(
    (issue) => {
      const { path, pointer } = issue;
      if (pointer === null) {
        openFile(path);
        return;
      }
      void store.contentsOf(path).then(
        (contents) => {
          const target: EditorRevealTarget | null =
            contents === null ? null : jsonPointerTarget(contents.text, pointer);
          openFile(path, target ?? undefined);
        },
        () => openFile(path),
      );
    },
    [openFile, store],
  );
}
