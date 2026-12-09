import { isRecord } from './is_record.ts';
import { isIconSource, mapIconFiles, type IconSource } from './icon_source.ts';
import { FRAMES_DIR, pathFolders } from './get_frame_paths.ts';
import { PackManifestInvalidError } from './pack_manifest_errors.ts';

/**
 * File name of a frame pack's manifest. The integration install writes one under
 * `.data/packs/<pack dir>/` for its own bookkeeping and, in a managed project,
 * publishes a copy at `@frames/<pack dir>/`.
 */
export const PACK_MANIFEST_FILENAME = '.pack.json';

/** Extensions of the files a frame pack installs. */
export const PACK_FILE_EXTENSIONS: readonly string[] = ['.md', '.json', '.arrow', '.svg'];

/**
 * Workspace globs of the files a frame pack can install. A frame store reads
 * them, so pack validation finds every file a manifest lists.
 */
export const PACK_FILE_PATTERNS: readonly string[] = PACK_FILE_EXTENSIONS.map(
  (extension) => `${FRAMES_DIR}/**/*${extension}`,
);

/** Workspace glob of the published pack manifests. */
export const PACK_MANIFEST_PATTERN = `${FRAMES_DIR}/**/${PACK_MANIFEST_FILENAME}`;

/** One file a pack installed. */
export interface PackManifestFile {
  /** Path relative to the pack directory, with `/` separators. */
  path: string;
  /** SHA-256 hex digest of the installed bytes. */
  sha256: string;
}

/** Records the package and files installed into one pack directory. */
export interface PackManifest {
  integrationId: string;
  /** Version of the package that shipped the pack; the CLI version for shipped packs. */
  version: string;
  /**
   * The integration's display title, or `null` when the manifest predates
   * this field.
   */
  title: string | null;
  /** The integration's icon, with file paths relative to the pack directory, or `null` when absent. */
  icon: IconSource | null;
  /** The installed files, sorted by path. The manifest does not list itself. */
  files: PackManifestFile[];
}

/** A pack whose manifest is published in the workspace. */
export interface InstalledPack {
  /** Workspace path of the pack directory, without a trailing `/`, e.g. `@frames/@opentelemetry`. */
  dir: string;
  integrationId: string;
  /** {@link PackManifest.version}. */
  version: string;
  /** {@link PackManifest.title}. */
  title: string | null;
  /**
   * {@link PackManifest.icon}, with file paths given as workspace paths, e.g.
   * `{ file: '@frames/@acme/icon.svg' }`.
   */
  icon: IconSource | null;
  /** The workspace paths of the files the manifest lists. */
  files: ReadonlySet<string>;
}

/**
 * The pack whose manifest is at `manifestPath`, with icon and file paths
 * resolved to workspace paths. `files` are the pack-relative paths the
 * manifest lists.
 */
export function installedPackOf(
  manifestPath: string,
  manifest: Pick<PackManifest, 'integrationId' | 'version' | 'title' | 'icon'>,
  files: Iterable<string>,
): InstalledPack {
  const packDir = packDirOf(manifestPath);
  const { integrationId, version, title, icon } = manifest;
  return {
    dir: packDir.slice(0, -1),
    integrationId,
    version,
    title,
    icon: icon === null ? null : mapIconFiles(icon, (file) => `${packDir}${file}`),
    files: new Set([...files].map((file) => `${packDir}${file}`)),
  };
}

/** A workspace file that a published pack manifest lists. */
export interface InstalledPackFile {
  /** Workspace path of the manifest that lists the file. */
  manifestPath: string;
  integrationId: string;
  version: string;
  /** SHA-256 hex digest the manifest records for the file. */
  sha256: string;
}

/** Returns whether `path` matches {@link PACK_MANIFEST_PATTERN}. */
export function isPackManifestPath(path: string): boolean {
  return path.startsWith(`${FRAMES_DIR}/`) && path.endsWith(`/${PACK_MANIFEST_FILENAME}`);
}

/** The directory, with a trailing `/`, of the pack whose manifest is at `manifestPath`. */
export function packDirOf(manifestPath: string): string {
  return manifestPath.slice(0, -PACK_MANIFEST_FILENAME.length);
}

/**
 * The paths at which a manifest could list `path`, nearest directory first: one
 * per ancestor directory below `@frames/`. Pack directories can nest, so a file
 * can sit below several of them.
 */
export function packManifestPathsOf(path: string): string[] {
  return pathFolders(path)
    .reverse()
    .map((folder) => `${FRAMES_DIR}/${folder}/${PACK_MANIFEST_FILENAME}`);
}

/** Parses manifest text, throwing {@link PackManifestInvalidError} when required fields are invalid. */
export function parsePackManifest(text: string, path: string): PackManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new PackManifestInvalidError(path, 'it is not valid JSON', { cause: error });
  }
  if (!isRecord(value)) {
    throw new PackManifestInvalidError(path, 'it is not an object');
  }
  const { integrationId, version, title = null, icon = null, files } = value;
  if (typeof integrationId !== 'string' || typeof version !== 'string') {
    throw new PackManifestInvalidError(path, '`integrationId` and `version` must be strings');
  }
  if (!isOptionalString(title)) {
    throw new PackManifestInvalidError(path, '`title` must be a string when present');
  }
  if (icon !== null && !isIconSource(icon)) {
    throw new PackManifestInvalidError(
      path,
      '`icon` must be an icon name or `{ file }` with a path or `{ light, dark }` paths',
    );
  }
  if (!Array.isArray(files) || !files.every(isManifestFile)) {
    throw new PackManifestInvalidError(path, '`files` must list `{ path, sha256 }` objects');
  }
  return { integrationId, version, title, icon, files };
}

function isOptionalString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isManifestFile(value: unknown): value is PackManifestFile {
  return isRecord(value) && typeof value.path === 'string' && typeof value.sha256 === 'string';
}
