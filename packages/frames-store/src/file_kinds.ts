import { FRAMES_DIR } from './get_frame_paths.ts';

/** The authored file kinds a workspace holds under `@frames/`. */
export type FileKind =
  'frame' | 'page' | 'templates' | 'workflows' | 'resources' | 'connectors' | 'secret';

export interface FileKindSpec {
  kind: FileKind;
  /** The file suffix, such as `.frame.json`. */
  suffix: string;
  /** The overlay suffix, or `null` when the kind has no overlay. */
  overlaySuffix: string | null;
  /**
   * File name of the kind's JSON Schema under `.data/schemas/` and
   * `packages/docs/schema/`. The name matches the schema document's `$id`.
   */
  schemaFile: string;
  /** Schema file of the overlay, or `null` when the kind takes none. */
  overrideSchemaFile: string | null;
  /** Whether pack installs and the CLI's project-file write add a `$schema` field to base and overlay files. */
  stampsSchema: boolean;
  /** Whether a change to a file of this kind selects dependants for validation. */
  affectsValidation: boolean;
}

function kind(
  name: FileKind,
  options: { overlay: boolean; stampsSchema: boolean; affectsValidation: boolean },
): FileKindSpec {
  return {
    kind: name,
    suffix: `.${name}.json`,
    overlaySuffix: options.overlay ? `.${name}.overrides.json` : null,
    schemaFile: `${name}.json`,
    overrideSchemaFile: options.overlay ? `${name}.overrides.json` : null,
    stampsSchema: options.stampsSchema,
    affectsValidation: options.affectsValidation,
  };
}

/** Every file kind, in the order their globs are listed. */
export const FILE_KINDS: readonly FileKindSpec[] = [
  kind('frame', { overlay: true, stampsSchema: true, affectsValidation: true }),
  kind('page', { overlay: true, stampsSchema: true, affectsValidation: true }),
  kind('templates', { overlay: true, stampsSchema: true, affectsValidation: true }),
  kind('workflows', { overlay: true, stampsSchema: true, affectsValidation: true }),
  kind('resources', { overlay: true, stampsSchema: true, affectsValidation: true }),
  kind('connectors', { overlay: true, stampsSchema: true, affectsValidation: true }),
  kind('secret', { overlay: false, stampsSchema: false, affectsValidation: false }),
];

/** The spec of each kind by name. */
export const FILE_KIND: Readonly<Record<FileKind, FileKindSpec>> = Object.fromEntries(
  FILE_KINDS.map((spec) => [spec.kind, spec]),
) as Record<FileKind, FileKindSpec>;

/** Workspace globs of the base files of every kind. */
export const FILE_KIND_PATTERNS: readonly string[] = FILE_KINDS.map(
  (spec) => `${FRAMES_DIR}/**/*${spec.suffix}`,
);

/** Workspace globs of every overlay file. A store reads overlays only when it includes these globs. */
export const FILE_KIND_OVERLAY_PATTERNS: readonly string[] = FILE_KINDS.flatMap((spec) =>
  spec.overlaySuffix === null ? [] : [`${FRAMES_DIR}/**/*${spec.overlaySuffix}`],
);

/** The kind of the base file at `path`, or `null` for any other file, overlays included. */
export function fileKindOf(path: string): FileKindSpec | null {
  if (isOverlayPath(path)) {
    return null;
  }
  return FILE_KINDS.find((spec) => path.endsWith(spec.suffix)) ?? null;
}

/** The file name of `path` without its kind suffix, such as `checkout` for `checkout.workflows.json`. */
export function fileStemOf(path: string): string {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const suffix = fileKindOf(path)?.suffix;
  return suffix === undefined ? file : file.slice(0, -suffix.length);
}

/** Returns whether `path` is a base file of `name`. */
export function isFileOfKind(path: string, name: FileKind): boolean {
  return fileKindOf(path)?.kind === name;
}

/** The kind whose overlay sits at `path`, or `null` when `path` is not an overlay. */
export function overlayKindOf(path: string): FileKindSpec | null {
  return (
    FILE_KINDS.find((spec) => spec.overlaySuffix !== null && path.endsWith(spec.overlaySuffix)) ??
    null
  );
}

/**
 * The schema file name for a base or overlay file of a kind that stamps `$schema`,
 * or `null` for any other path.
 */
export function schemaFileFor(path: string): string | null {
  const overlay = overlayKindOf(path);
  if (overlay !== null) {
    return overlay.stampsSchema ? overlay.overrideSchemaFile : null;
  }
  const base = fileKindOf(path);
  return base?.stampsSchema ? base.schemaFile : null;
}

/** Returns whether `path` is an overlay of a kind that takes one. */
export function isOverlayPath(path: string): boolean {
  return overlayKindOf(path) !== null;
}

/** Returns the overlay path for a base path, or `null` when its kind takes no overlay. */
export function overlayPathFor(basePath: string): string | null {
  const spec = fileKindOf(basePath);
  return spec === null || spec.overlaySuffix === null
    ? null
    : basePath.slice(0, -spec.suffix.length) + spec.overlaySuffix;
}

/** `paths` and the overlay paths of each, whether or not those exist. */
export function withOverlayPaths(paths: Iterable<string>): Set<string> {
  const all = new Set<string>();
  for (const path of paths) {
    all.add(path);
    const overlay = overlayPathFor(path);
    if (overlay !== null) {
      all.add(overlay);
    }
  }
  return all;
}

/** Returns the base path for an overlay, or `null` when `path` is not an overlay. */
export function toBasePath(path: string): string | null {
  const spec = overlayKindOf(path);
  return spec === null ? null : path.slice(0, -spec.overlaySuffix!.length) + spec.suffix;
}
