import { ENTRY_KINDS } from '@noemata/frames-schema/commands/entry_kinds.ts';
import { fileKindOf, overlayPathFor } from '@noemata/frames-store/file_kinds.ts';
import { jsonPointerTarget } from '../../editor/json_pointer_target.ts';
import type { EditorRevealTarget } from '../../editor/reveal_target.ts';

/** The file and optional position where the editor opens an entry. */
export interface EntryLocation {
  path: string;
  target: EditorRevealTarget | null;
}

/**
 * Locates `name` in the file at `path`. Uses the overlay when it defines the
 * entry and the base file otherwise. The base file opens at its start when
 * neither file defines the entry or the file kind has no entries. `readText`
 * returns file text or `null` when the file does not exist.
 */
export async function locateEntry(
  path: string,
  name: string,
  readText: (path: string) => Promise<string | null>,
): Promise<EntryLocation> {
  const kind = fileKindOf(path)?.kind;
  const section = Object.values(ENTRY_KINDS).find((spec) => spec.fileKind === kind)?.key;
  if (section === undefined) {
    return { path, target: null };
  }
  const pointer = `/${section}/${name}`;
  const overlayPath = overlayPathFor(path);
  const [base, overlay] = await Promise.all([
    readText(path),
    overlayPath === null ? null : readText(overlayPath),
  ]);
  const overlayTarget = overlay === null ? null : jsonPointerTarget(overlay, pointer);
  if (overlayPath !== null && overlayTarget !== null) {
    return { path: overlayPath, target: overlayTarget };
  }
  return { path, target: base === null ? null : jsonPointerTarget(base, pointer) };
}
