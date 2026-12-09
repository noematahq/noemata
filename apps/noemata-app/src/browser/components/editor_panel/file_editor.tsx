import { Editor } from '../../editor/editor.tsx';
import type { EditorRevealTarget } from '../../editor/reveal_target.ts';
import { useEditorTheme } from '../../ui/editor/use_editor_theme.ts';
import type { EditableFileHandle } from './editable_file_handle.ts';
import { languageForPath } from './language_for_path.ts';
import { schemaForPath } from './schema_for_path.ts';

export interface FileEditorProps {
  activePath: string;
  handle: EditableFileHandle;
  onSave(): void;
  /**
   * A one-shot focus token: defined only when an explicit open / reveal / tab
   * select asked to focus this file, `undefined` for a bare (re)mount so the
   * editor doesn't steal focus.
   */
  focusGeneration?: number;
  /** A line/range to scroll into view and select on focus, if requested. */
  revealTarget?: EditorRevealTarget;
  /** Marks the pending focus request consumed once the editor focuses. */
  onFocused?(): void;
}

/**
 * The Monaco editor for the active file. Keyed by path, it mounts an editor for
 * that file's {@link EditableFileHandle.doc}. It focuses only for a pending
 * `focusGeneration` request, scrolls `revealTarget` into view when provided, and
 * calls `onFocused` to consume the request. A bare re-mount does not take focus.
 * The editor language comes from the file extension; its JSON Schema comes from
 * the file kind. Saving (⌘S) reformats the buffer before persisting it. A file
 * whose {@link EditableFileHandle.access} is not `writable` opens read-only.
 */
export function FileEditor({
  activePath,
  handle,
  onSave,
  focusGeneration,
  revealTarget,
  onFocused,
}: FileEditorProps) {
  const theme = useEditorTheme();
  return (
    <Editor
      key={activePath}
      language={languageForPath(activePath)}
      schema={schemaForPath(activePath)}
      doc={handle.doc}
      readOnly={handle.access.type !== 'writable'}
      theme={theme}
      onSave={onSave}
      focusGeneration={focusGeneration}
      revealTarget={revealTarget}
      onFocused={onFocused}
    />
  );
}
