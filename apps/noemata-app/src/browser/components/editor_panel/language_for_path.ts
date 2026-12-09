import type { EditorLanguage } from '../../editor/editor.tsx';

const LANGUAGE_BY_EXTENSION: Record<string, EditorLanguage> = {
  json: 'json',
  md: 'markdown',
  sql: 'sql',
  svg: 'xml',
};

/**
 * Returns the editor language for a workspace file based on its extension.
 * Unrecognized extensions use `plaintext`, which shows no diagnostics.
 */
export function languageForPath(path: string): EditorLanguage {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION[extension] ?? 'plaintext';
}
