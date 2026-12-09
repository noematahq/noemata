import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { File } from '@noemata/cwd/file_system';
import { escapePointerSegment } from '@noemata/cwd/json';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { fileKindOf, overlayPathFor } from '@noemata/frames-store/file_kinds.ts';
import type { CatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import {
  type AnyEnabledSpec,
  type EnabledOptions,
  type EnabledResult,
} from '@noemata/frames-schema/commands/enabled_specs.ts';
import {
  appliesOf,
  ENTRY_KINDS,
  type EntryKind,
} from '@noemata/frames-schema/commands/entry_kinds.ts';
import type { CatalogKind } from '../catalog/catalog_kind.ts';
import { CONNECTOR_CATALOG } from '../catalog/connector_catalog.ts';
import { parseEntryRef } from '../catalog/entry_ref.ts';
import { RESOURCE_CATALOG } from '../catalog/resource_catalog.ts';
import { WORKFLOW_CATALOG } from '../catalog/workflow_catalog.ts';
import type { FrameStore } from '../store/frame_store.ts';
import {
  definesEntry,
  entryFileValue,
  editInPlace,
  newFile,
  readIndexed,
  writeEdit,
  type Edit,
} from './entry_file_edits.ts';

/** The fields of a command context that an enable or disable command reads. */
export type EnabledContext = Pick<CommandContext<EnabledOptions>, 'args' | 'io' | 'signal'>;

const CATALOGS: Record<EntryKind, CatalogKind<CatalogRow>> = {
  workflow: WORKFLOW_CATALOG,
  resource: RESOURCE_CATALOG,
  connector: CONNECTOR_CATALOG,
};

/**
 * Sets `enabled` for the entry named by `context.args.ref` to `spec.enabled`.
 * Writes to the file's override when an installed pack manages the file, the
 * base does not define the entry, or the override already sets `enabled` for
 * it; otherwise, edits the base file. Writes require the file hash recorded in
 * the store's tree. Fails when the ref has no entry or the target changed
 * after indexing. Does not publish.
 */
export async function setEnabled(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  spec: AnyEnabledSpec,
  { args, signal }: EnabledContext,
): Promise<EnabledResult> {
  const { ref } = args;
  const { kind, enabled } = spec;
  const { key } = ENTRY_KINDS[kind];
  const tree = store.getFrameTree();
  const entry = await findEntry(store, kind, ref, signal);
  const pack = await store.packOf(entry.Path);
  const base = await readIndexed(directory, entry.Path, tree.entries.get(entry.Path), signal);
  if (base === null) {
    throw new CommandFailedError(`"${entry.Path}" is missing.`);
  }
  // Every file kind that defines these entries takes an overlay.
  const overlayPath = overlayPathFor(entry.Path)!;
  const overlay = await readIndexed(directory, overlayPath, tree.overlays.get(overlayPath), signal);
  // Keep the write in the base only when the base defines the entry and the overlay omits `enabled`.
  const target =
    pack !== null ||
    !definesEntry(base, key, entry.Name) ||
    (overlay !== null && definesEntry(overlay, key, entry.Name, 'enabled'))
      ? overlayPath
      : entry.Path;
  const pointer = `/${key}/${escapePointerSegment(entry.Name)}/enabled`;
  const applies = appliesOf(kind, target);
  const result = (changed: boolean): EnabledResult => ({ path: target, pointer, changed, applies });
  if (entry.Enabled === enabled) {
    return result(false);
  }

  const path = [key, entry.Name, 'enabled'];
  const current = target === entry.Path ? base : overlay;
  const edit =
    current === null
      ? newOverride(base, entry.Path, path, enabled)
      : editInPlace(current, path, enabled);
  await writeEdit(directory, target, edit, signal);
  return result(true);
}

/** Returns the valid catalog row for `ref`, or fails when the row has an error or is absent. */
async function findEntry(
  store: FrameStore,
  kind: EntryKind,
  ref: string,
  signal: AbortSignal,
): Promise<Extract<CatalogRow, { Error: null }>> {
  const parsed = parseEntryRef(ref);
  if (parsed === null) {
    throw new CommandFailedError(`"${ref}" is not a ${kind} ref. Use <path>#<name>.`);
  }
  const { path } = parsed;
  const rows = await CATALOGS[kind].list(store, { paths: [path], owner: null }, signal, {
    plan: false,
  });
  // A file that failed to load is one row whose `Ref` is the file path.
  const row = rows.find((candidate) => candidate.Ref === ref || candidate.Ref === path);
  if (row !== undefined && row.Error !== null) {
    throw new CommandFailedError(`${row.Ref}: ${row.Error}`);
  }
  if (row === undefined || row.Ref !== ref) {
    throw new CommandFailedError(`No ${kind} "${ref}" in the workspace.`);
  }
  return row;
}

/** Creates an override document for `basePath`, requiring the path to be absent. */
function newOverride(
  base: File,
  basePath: string,
  path: (string | number)[],
  enabled: boolean,
): Edit {
  const schema = overrideSchemaOf(basePath, base);
  return newFile(schema === null ? {} : { $schema: schema }, path, enabled);
}

/**
 * Returns the base file's `$schema` with the override schema filename, or
 * `null` when the base does not name its kind's schema file.
 */
function overrideSchemaOf(basePath: string, base: File): string | null {
  const kind = fileKindOf(basePath);
  if (kind === null || kind.overrideSchemaFile === null) {
    return null;
  }
  const schema = entryFileValue(base, ['$schema']);
  return typeof schema === 'string' && schema.endsWith(kind.schemaFile)
    ? schema.slice(0, -kind.schemaFile.length) + kind.overrideSchemaFile
    : null;
}
