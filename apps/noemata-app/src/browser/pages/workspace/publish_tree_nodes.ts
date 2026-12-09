import { OBJECT_KINDS, type ObjectKind } from '@noemata/frames/shared/catalog/object_keys.ts';
import { CORE_PACK_IDS } from '@noemata/frames/shared/store/core_packs.ts';
import { FRAMES_DIR, pathFolders } from '@noemata/frames-store/get_frame_paths.ts';
import { PACK_MANIFEST_FILENAME, type InstalledPack } from '@noemata/frames-store/pack_manifest.ts';
import type { PreviewObjectChangeDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { InstalledPacks } from '../../workspace/use_installed_packs.ts';
import { CHANGE_KIND_PALETTE } from '../../components/file_change_list/change_kind.ts';
import type { PublishChange, PublishObjects } from './publish_types.ts';
import type { PackVersionChange, PackVersionChanges } from './use_pack_versions.ts';

/** A changed workflow, resource, connector, or secret, with its kind. */
export interface PublishObjectRow extends PreviewObjectChangeDTO {
  objectKind: ObjectKind;
}

/** A frame that hosts changed files or objects. */
export interface PublishFrame {
  /** Route ID of the frame, with its `{Name}` segments. */
  route: string;
  /** The folder that holds the frame's `*.frame.json`. */
  folder: string;
}

/**
 * Returns the frames hosting `path`, outermost first and the deepest host last.
 * The list is empty when no frame hosts the path. `deleted` is whether the
 * draft deletes the path, so the lookup reads the served revision.
 */
export type PublishFramesOf = (path: string, deleted: boolean) => readonly PublishFrame[];

/** A changed file of a frame's Files group. */
export interface PublishFileRow {
  change: PublishChange;
  /** The path relative to the frame's folder, or the full path for a file no frame hosts. */
  name: string;
  /**
   * Whether the file belongs to an installed pack's version: the pack's
   * manifest, a file the draft's manifest lists, or a deleted file the
   * published manifest lists. Its change is discarded with the pack's other
   * changes.
   */
  integration: boolean;
}

/** A group of a frame's own changed objects of one kind, or of its own changed files. */
export type PublishTreeGroup =
  | { objects: { key: string; kind: ObjectKind; rows: PublishObjectRow[] } }
  | { files: { key: string; rows: PublishFileRow[] } };

/**
 * A frame node, or the root node that holds files with no host frame.
 * A frame without changes of its own and with one child is merged into that
 * child, and the row name combines their relative routes.
 */
export interface PublishFrameNode {
  key: string;
  /** Route ID of the frame, or `null` for the root, which holds the files no frame hosts. */
  route: string | null;
  /** The route relative to the parent row's route. */
  name: string;
  /** Object groups in `OBJECT_KINDS` order, then the Files group. Only groups with changes are listed. */
  groups: PublishTreeGroup[];
  /** Child frames, sorted by name. */
  frames: PublishFrameNode[];
  /** The changed files in the frame and its child frames, sorted. */
  paths: string[];
  /** The changed files of {@link paths} that do not belong to a pack's version, sorted. */
  userPaths: string[];
}

/**
 * Who a top-level node's changes belong to:
 * - `integration`: an installed pack, with its version change when the draft
 *   changes the pack's manifest.
 * - `system`: the core packs and the files outside `@frames/`.
 * - `workspace`: the other files.
 */
export type PublishOwner =
  | { integration: { pack: InstalledPack; version: PackVersionChange | null } }
  | { system: Record<string, never> }
  | { workspace: Record<string, never> };

/**
 * The changes of one {@link PublishOwner}. The tree shows one row per node
 * and lists {@link content} below it.
 */
export interface PublishPackNode {
  key: string;
  owner: PublishOwner;
  /**
   * The changes, grouped by frame. A frame at the pack's folder is merged into
   * this node, so its groups and child frames are listed directly below the pack.
   */
  content: PublishFrameNode;
}

/** Lists the changed objects of every kind. */
export function publishObjectRowsOf(objects: PublishObjects): PublishObjectRow[] {
  return OBJECT_KINDS.flatMap((kind) =>
    objects.changes[kind].map((change) => ({ ...change, objectKind: kind })),
  );
}

/**
 * Groups changed files and objects by their {@link PublishOwner}, then under
 * the deepest frame that `framesOf` returns for each path. Deleted objects use
 * the host of their declaring file in the served revision. Frames without
 * changes in their subtree are omitted. Integrations are sorted by title,
 * followed by System and then the other workspace files. A pack whose
 * manifest the draft deletes keeps its row, as its published manifest
 * describes it, until the deletion is published.
 */
export function publishTreeOf(
  changes: readonly PublishChange[],
  objects: readonly PublishObjectRow[],
  framesOf: PublishFramesOf,
  draftPacks: InstalledPacks,
  versions: PackVersionChanges,
): PublishPackNode[] {
  const packs = withRemovedPacks(draftPacks, versions);
  const roots = new Map<string, { owner: PublishOwner; root: MutableFrame }>();
  const rootOf = (path: string): MutableFrame => {
    const owner = ownerOf(packs, versions, path);
    const key = ownerKeyOf(owner);
    let entry = roots.get(key);
    if (entry === undefined) {
      entry = {
        owner,
        root: { key, frame: null, files: [], objects: new Map(), frames: new Map() },
      };
      roots.set(key, entry);
    }
    return entry.root;
  };
  const nodeOf = (path: string, deleted: boolean): MutableFrame =>
    framesOf(path, deleted).reduce((parent, frame) => {
      const existing = parent.frames.get(frame.route);
      if (existing !== undefined) {
        return existing;
      }
      const node: MutableFrame = {
        key: `frame:${frame.route}`,
        frame,
        files: [],
        objects: new Map(),
        frames: new Map(),
      };
      parent.frames.set(frame.route, node);
      return node;
    }, rootOf(path));
  for (const change of changes) {
    const node = nodeOf(change.path, change.kind === 'deleted');
    node.files.push({
      change,
      name: fileNameIn(change.path, node.frame),
      integration: isIntegrationFile(packs, versions, change),
    });
  }
  for (const object of objects) {
    const node = nodeOf(object.path, object.kind === 'deleted');
    const rows = node.objects.get(object.objectKind) ?? [];
    rows.push(object);
    node.objects.set(object.objectKind, rows);
  }
  return [...roots.values()]
    .map(({ owner, root }) => packNodeOf(owner, root))
    .sort(comparePackNodes);
}

/** The pack's title, or its folder when the manifest has no title. */
export function packTitleOf(pack: InstalledPack): string {
  return pack.title ?? pack.dir;
}

/** Describes a pack's version change, e.g. `0.4.1 → 0.5.0`. */
export function versionLabelOf(change: PackVersionChange): string | null {
  const served = change.served?.version ?? null;
  const { draft } = change;
  if (served === draft) {
    return draft === null ? null : `${draft}, rebuilt`;
  }
  if (served === null) {
    return `new, ${draft}`;
  }
  return draft === null ? `${served}, removed` : `${served} → ${draft}`;
}

/**
 * The label and palette of a version change. A new pack uses the palette of an
 * added file, a removed pack that of a deleted file, and another change that of
 * a modified file.
 */
export function versionBadgeOf(
  version: PackVersionChange | null,
): { label: string; palette: string } | null {
  const label = version === null ? null : versionLabelOf(version);
  if (version === null || label === null) {
    return null;
  }
  const kind = version.served === null ? 'added' : version.draft === null ? 'deleted' : 'modified';
  return { label, palette: CHANGE_KIND_PALETTE[kind] };
}

/** `packs`, plus each pack whose manifest the draft deletes, as its published manifest describes it. */
function withRemovedPacks(packs: InstalledPacks, versions: PackVersionChanges): InstalledPacks {
  const removed = [...versions].flatMap(([dir, { served, draft }]) =>
    draft === null && served !== null && !packs.has(dir) ? [[dir, served] as const] : [],
  );
  return removed.length === 0 ? packs : new Map([...packs, ...removed]);
}

/** The owner of a changed path. */
function ownerOf(packs: InstalledPacks, versions: PackVersionChanges, path: string): PublishOwner {
  const pack = packOfPath(packs, path);
  if (pack === null) {
    return path.startsWith(`${FRAMES_DIR}/`) ? { workspace: {} } : { system: {} };
  }
  return CORE_PACK_IDS.has(pack.integrationId)
    ? { system: {} }
    : { integration: { pack, version: versions.get(pack.dir) ?? null } };
}

function ownerKeyOf(owner: PublishOwner): string {
  if ('integration' in owner) {
    return `pack:${owner.integration.pack.dir}`;
  }
  return 'system' in owner ? 'system' : 'pack:';
}

/** Whether a changed file belongs to the version of the pack that contains it (see {@link PublishFileRow.integration}). */
function isIntegrationFile(
  packs: InstalledPacks,
  versions: PackVersionChanges,
  { path, kind }: PublishChange,
): boolean {
  const pack = packOfPath(packs, path);
  if (pack === null) {
    return false;
  }
  return (
    path === `${pack.dir}/${PACK_MANIFEST_FILENAME}` ||
    pack.files.has(path) ||
    (kind === 'deleted' && (versions.get(pack.dir)?.served?.files.has(path) ?? false))
  );
}

/** The pack whose folder is the nearest ancestor of `path`, or `null` when no pack folder contains it. */
function packOfPath(packs: InstalledPacks, path: string): InstalledPack | null {
  for (const folder of pathFolders(path).reverse()) {
    const pack = packs.get(`${FRAMES_DIR}/${folder}`);
    if (pack !== undefined) {
      return pack;
    }
  }
  return null;
}

function packNodeOf(owner: PublishOwner, root: MutableFrame): PublishPackNode {
  const [only] = root.frames.values();
  const own = root.files.length > 0 || root.objects.size > 0;
  // The frame at the pack's folder is the pack itself, so the pack row stands in for its frame row.
  const content =
    'integration' in owner &&
    !own &&
    root.frames.size === 1 &&
    only?.frame?.folder === owner.integration.pack.dir
      ? only
      : root;
  return { key: root.key, owner, content: frameNodeOf(content, null, false) };
}

/** Integrations by title, then System, then the other workspace files. */
function comparePackNodes(a: PublishPackNode, b: PublishPackNode): number {
  if ('integration' in a.owner && 'integration' in b.owner) {
    return packTitleOf(a.owner.integration.pack).localeCompare(
      packTitleOf(b.owner.integration.pack),
    );
  }
  return ownerRank(a.owner) - ownerRank(b.owner);
}

function ownerRank(owner: PublishOwner): number {
  if ('integration' in owner) {
    return 0;
  }
  return 'system' in owner ? 1 : 2;
}

interface MutableFrame {
  /** `frame:<route>` for a frame, or the pack node's key for a root. */
  key: string;
  /** The frame, or `null` for the root. */
  frame: PublishFrame | null;
  files: PublishFileRow[];
  objects: Map<ObjectKind, PublishObjectRow[]>;
  /** Child frames by route ID. */
  frames: Map<string, MutableFrame>;
}

/**
 * Builds the node of `node`. With `merge`, a frame without changes of its own
 * and with one child is merged into that child.
 */
function frameNodeOf(node: MutableFrame, parent: string | null, merge: boolean): PublishFrameNode {
  const route = node.frame?.route ?? null;
  const own = node.files.length > 0 || node.objects.size > 0;
  const children = [...node.frames.values()];
  const [only] = children;
  if (merge && route !== null && !own && children.length === 1 && only !== undefined) {
    return frameNodeOf(only, parent, true);
  }
  const { key } = node;
  const groups: PublishTreeGroup[] = OBJECT_KINDS.flatMap((kind) => {
    const rows = node.objects.get(kind);
    return rows === undefined
      ? []
      : [
          {
            objects: {
              key: `${key}#${kind}`,
              kind,
              rows: [...rows].sort((a, b) => a.ref.localeCompare(b.ref)),
            },
          },
        ];
  });
  if (node.files.length > 0) {
    groups.push({
      files: {
        key: `${key}#files`,
        rows: [...node.files].sort((a, b) => a.name.localeCompare(b.name)),
      },
    });
  }
  const frames = children
    .map((child) => frameNodeOf(child, route, true))
    .sort((a, b) => a.name.localeCompare(b.name));
  const userFiles = node.files.filter((file) => !file.integration);
  return {
    key,
    route,
    name: nameOf(node.frame, parent),
    groups,
    frames,
    paths: [
      ...node.files.map((file) => file.change.path),
      ...frames.flatMap((frame) => frame.paths),
    ].sort(),
    userPaths: [
      ...userFiles.map((file) => file.change.path),
      ...frames.flatMap((frame) => frame.userPaths),
    ].sort(),
  };
}

/** The route of `frame` relative to `parent`. The frame at the empty route is named by its folder. */
function nameOf(frame: PublishFrame | null, parent: string | null): string {
  if (frame === null) {
    return '';
  }
  if (frame.route === '') {
    return frame.folder;
  }
  return parent !== null && parent !== '' && frame.route.startsWith(`${parent}/`)
    ? frame.route.slice(parent.length + 1)
    : frame.route;
}

/** The path of a file relative to the folder of `frame`, or the full path outside that folder. */
function fileNameIn(path: string, frame: PublishFrame | null): string {
  const folder = frame === null ? null : `${frame.folder}/`;
  return folder !== null && path.startsWith(folder) ? path.slice(folder.length) : path;
}

/**
 * Returns the keys of the rows to open so the row of `path` is visible: its
 * pack, the frames that contain it, and the Files group that lists it.
 */
export function openKeysOf(packs: readonly PublishPackNode[], path: string): string[] {
  const node = packs.find(({ content }) => content.paths.includes(path));
  return node === undefined ? [] : [node.key, ...frameOpenKeysOf(node.content, path)];
}

function frameOpenKeysOf(root: PublishFrameNode, path: string): string[] {
  for (const group of root.groups) {
    if ('files' in group && group.files.rows.some((row) => row.change.path === path)) {
      return [group.files.key];
    }
  }
  for (const frame of root.frames) {
    if (frame.paths.includes(path)) {
      return [frame.key, ...frameOpenKeysOf(frame, path)];
    }
  }
  return [];
}
