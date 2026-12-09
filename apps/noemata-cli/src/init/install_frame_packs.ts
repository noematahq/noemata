import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { isOverlayPath, schemaFileFor } from '@noemata/frames-store/file_kinds.ts';
import { iconFilePaths } from '@noemata/frames-store/icon_source.ts';
import {
  PACK_FILE_EXTENSIONS,
  PACK_MANIFEST_FILENAME,
} from '@noemata/frames-store/pack_manifest.ts';
import type { IntegrationIcon } from '@noemata/integration-sdk';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import type { Provenance } from '@noemata/frames-schema/document/provenance.ts';
import { SCHEMAS_DIR, STATE_DIR } from '../project/project_paths.ts';
import { schemaRef } from '../project/schema/write_schemas.ts';
import {
  framePackPaths,
  readFramePackManifest,
  type RecordedPackManifest,
} from './frame_pack_paths.ts';
import {
  classifyPackFile,
  resolvePackFileAction,
  type PackFileVerdict,
  type PackLocalChanges,
} from './pack_divergence.ts';
import { removePackGitignore } from './pack_gitignore.ts';
import { PackIconFileMissingError } from './pack_icon_errors.ts';
import {
  type PackFile,
  removeEmptyDirsUpTo,
  removeWithinDir,
  sha256,
  toPosix,
  tryHashFile,
  writeJSONManifest,
  writePackFile,
} from './pack_io.ts';

const FRAMES_DIR = '@frames';

/** The directories a frame pack is walked from. */
interface FramePackRef {
  /** Absolute path to the pack's root directory. */
  dir: string;
  /**
   * Additional roots unioned into the pack, walked like `dir` with their
   * relative layout preserved. A root that doesn't exist is skipped; on a
   * path collision the later root wins. The `noemata` pack composes its
   * checked-in frames with the `@noemata/docs` content tree this way.
   */
  overlays?: readonly string[];
}

export interface FramePackInstallEntry {
  integrationId: string;
  /** Version of the package that ships the pack, recorded in the manifest. */
  version: string;
  /** Where the pack installs, relative to `@frames/`. */
  packDir: string;
  integrationName: string;
  /** The integration's icon, or `null` when its manifest declares none. */
  integrationIcon: IntegrationIcon | null;
  pack: FramePackRef;
}

export interface InstallFramePacksOptions {
  /** Whether to print what was written and removed; off for a throwaway workspace. Default on. */
  report?: boolean;
  /** What happens to a pack file the user changed or deleted. Default `overwrite`. */
  localChanges?: PackLocalChanges;
}

export interface InstallFramePacksResult {
  /**
   * Workspace-relative paths (`@frames/<pack dir>/…`) this run wrote. Lists only files
   * whose bytes actually changed — a byte-identical rewrite is skipped and not
   * reported — so it doubles as the scope for post-install validation.
   */
  written: string[];
  /** Count of files that needed nothing: already matching source on both sides. */
  skipped: number;
  /** Workspace-relative paths removed because upstream dropped them. */
  removed: string[];
  /**
   * Paths deliberately left as the user has them: a preserved edit or deletion
   * under `localChanges: 'keep'`, or a pack adopted because it had no recorded
   * base. Distinct from
   * {@link skipped}, which is the nothing-to-do case.
   */
  kept: string[];
}

/** One pack file's place in the plan, before anything is written. */
interface PlannedFile {
  relPath: string;
  workspacePath: string;
  /** `null` when the source no longer ships this file. */
  source: PackFile | null;
  shippedOld: string | null;
  onDisk: string | null;
  verdict: PackFileVerdict;
}

interface PackPlan {
  entry: FramePackInstallEntry;
  installDir: string;
  cacheDir: string;
  files: PlannedFile[];
}

/**
 * Install (or refresh) each integration's frame pack under
 * `<projectDir>/@frames/@<integration-id>/`, from the integration's source
 * `frames/` directory.
 *
 * Every file is classified against what Noemata last installed — recorded in the
 * manifest under `.data/packs/@<id>/` — so a local change can be told apart from
 * an upstream one (see `pack_divergence.ts`). By default each pack is kept
 * matching source: a local change or deletion is overwritten.
 *
 * A pack that is already materialized but has no recorded base is adopted, never
 * overwritten: without a base there is no way to tell an untouched install from an
 * edited one.
 *
 * `syncPackFiles` uses this manifest to generate the pack's `.gitignore` and
 * publish it at `@frames/<pack dir>/.pack.json`.
 *
 * Pack files are not schema-validated here; that's a separate concern handled by
 * the FrameStore at load time.
 */
export async function installFramePacks(
  entries: FramePackInstallEntry[],
  projectDir: string,
  options: InstallFramePacksOptions = {},
): Promise<InstallFramePacksResult> {
  const plans = await Promise.all(entries.map((entry) => planFramePack(entry, projectDir)));

  // Packs write to disjoint directories, so they apply concurrently. Each returns
  // its own tallies rather than sharing one accumulator, so the merge order — and
  // therefore the reported path order — stays deterministic.
  const applied = await Promise.all(
    plans.map((plan) => applyPackPlan(plan, options.localChanges ?? 'overwrite')),
  );
  const result = applied.reduce(mergeResults, {
    written: [],
    skipped: 0,
    removed: [],
    kept: [],
  });

  if (options.report ?? true) {
    reportOutcome(result);
  }
  return result;
}

/**
 * Read source, disk and the retained base, and classify every file. Reads only —
 * so `--dry-run` and the real run share one code path and cannot disagree.
 */
async function planFramePack(entry: FramePackInstallEntry, projectDir: string): Promise<PackPlan> {
  const { installDir, cacheDir } = framePackPaths(projectDir, entry.packDir);
  // Workspace-relative root. Pack `relPath`s are already posix (`toPosix` at walk
  // time), so these compose without re-normalizing.
  const packRoot = `${FRAMES_DIR}/${entry.packDir}`;

  const schemasDir = path.join(projectDir, STATE_DIR, SCHEMAS_DIR);

  const manifest = await readFramePackManifest(projectDir, entry.packDir);

  // Stamp each stamped kind's `$schema` and `provenance` *before* hashing, so
  // the base hash describes the bytes that land on disk. Done at install (not
  // in the source packs) because the schema's relative path depends on the
  // file's depth under `@frames/<pack dir>/`.
  const source = (await collectPackFiles(entry.pack)).map((file) => {
    const schemaFile = schemaFileFor(file.relPath);
    if (schemaFile === null) {
      return file;
    }
    // Overlay schemas have no `provenance` field.
    const provenance: Provenance | null = isOverlayPath(file.relPath)
      ? null
      : { integration: { id: entry.integrationId } };
    return withInstallStamps(file, installDir, path.join(schemasDir, schemaFile), provenance);
  });

  const sourceByPath = new Map(source.map((file) => [file.relPath, file]));
  const iconFiles = entry.integrationIcon === null ? [] : iconFilePaths(entry.integrationIcon);
  const missingIconFile = iconFiles.find((file) => !sourceByPath.has(file));
  if (missingIconFile !== undefined) {
    throw new PackIconFileMissingError(entry.integrationId, missingIconFile);
  }
  const baseByPath = new Map((manifest?.files ?? []).map((e) => [e.path, e.sha256]));
  const relPaths = [...new Set([...sourceByPath.keys(), ...baseByPath.keys()])].sort();

  const files = await Promise.all(
    relPaths.map(async (relPath): Promise<PlannedFile> => {
      const file = sourceByPath.get(relPath) ?? null;
      const shippedOld = baseByPath.get(relPath) ?? null;
      const onDisk = await tryHashFile(path.join(installDir, relPath));
      const shippedNew = file ? sha256(file.contents) : null;
      return {
        relPath,
        workspacePath: `${packRoot}/${relPath}`,
        source: file,
        shippedOld,
        onDisk,
        verdict: classifyPackFile({ shippedOld, onDisk, shippedNew }),
      };
    }),
  );

  return { entry, installDir, cacheDir, files };
}

/** Fold two runs' tallies together, preserving order. */
function mergeResults(
  a: InstallFramePacksResult,
  b: InstallFramePacksResult,
): InstallFramePacksResult {
  return {
    written: [...a.written, ...b.written],
    skipped: a.skipped + b.skipped,
    removed: [...a.removed, ...b.removed],
    kept: [...a.kept, ...b.kept],
  };
}

async function applyPackPlan(
  plan: PackPlan,
  localChanges: PackLocalChanges,
): Promise<InstallFramePacksResult> {
  const result: InstallFramePacksResult = {
    written: [],
    skipped: 0,
    removed: [],
    kept: [],
  };

  for (const file of plan.files) {
    if ('unchanged' in file.verdict) {
      result.skipped += 1;
      continue;
    }

    const planned = resolvePackFileAction(file.verdict, localChanges);
    if (!('applyUpstream' in planned)) {
      result.kept.push(file.workspacePath);
      continue;
    }

    if (file.source) {
      const installed = await writePackFile(plan.installDir, file.source);
      if (installed.written) {
        result.written.push(file.workspacePath);
      } else {
        result.skipped += 1;
      }
      continue;
    }

    // Upstream dropped it. Only remove what is actually there.
    if (file.onDisk !== null) {
      await removeWithinDir(plan.installDir, file.relPath);
      result.removed.push(file.workspacePath);
    }
  }

  await recordPackBase(plan);
  return result;
}

/**
 * Record exactly the current source as the base for the next run. Uniform across
 * every outcome, so an adopted file is compared against what upstream shipped
 * on the next run.
 *
 * Hashes only: the manifest is all the classifier needs. Retaining the bytes too
 * would only buy a diff to *show*, which nothing here does yet.
 */
async function recordPackBase(plan: PackPlan): Promise<void> {
  const manifest: RecordedPackManifest = {
    integrationId: plan.entry.integrationId,
    version: plan.entry.version,
    title: plan.entry.integrationName,
    icon: plan.entry.integrationIcon,
    schemaVersion: SERVED_SCHEMA_VERSIONS.newest,
    files: plan.files
      .flatMap((file) =>
        file.source ? [{ path: file.relPath, sha256: sha256(file.source.contents) }] : [],
      )
      .sort((a, b) => a.path.localeCompare(b.path)),
  };
  await writeJSONManifest(plan.cacheDir, PACK_MANIFEST_FILENAME, manifest);
}

function reportOutcome(result: InstallFramePacksResult): void {
  const parts: string[] = [];
  if (result.written.length > 0) {
    parts.push(`wrote ${result.written.length} file${result.written.length === 1 ? '' : 's'}`);
  }
  if (result.removed.length > 0) {
    parts.push(
      `removed ${result.removed.length} stale file${result.removed.length === 1 ? '' : 's'}`,
    );
  }
  if (parts.length > 0) {
    clack.log.success(`Frame packs: ${parts.join(', ')}.`);
  }
}

/**
 * Remove the frame pack at `packDir`, its published manifest, and its retained
 * base when `integrations.remove_orphans` is enabled and the integration is
 * removed from the project config.
 */
export async function removeFramePack(
  packDir: string,
  projectDir: string,
): Promise<{ removed: number }> {
  const { installDir, cacheDir } = framePackPaths(projectDir, packDir);

  const manifest = await readFramePackManifest(projectDir, packDir);
  if (!manifest) {
    return { removed: 0 };
  }

  await Promise.all([
    ...manifest.files.map((entry) => removeWithinDir(installDir, entry.path)),
    // The pack's generated ignore file goes with it: whatever the user keeps in
    // this directory is theirs once the pack is gone.
    removePackGitignore(installDir),
    fsp.rm(path.join(installDir, PACK_MANIFEST_FILENAME), { force: true }),
  ]);
  await removeEmptyDirsUpTo(installDir, installDir);
  await fsp.rm(cacheDir, { recursive: true, force: true });
  return { removed: manifest.files.length };
}

/**
 * Sets a pack file's `$schema` to the relative path of {@link schemaFile} from
 * its install location and sets `provenance` when {@link provenance} is not
 * `null`. Files that do not parse as JSON pass through unchanged; the
 * FrameStore reports the parse error when it loads them.
 */
function withInstallStamps(
  file: PackFile,
  installDir: string,
  schemaFile: string,
  provenance: Provenance | null,
): PackFile {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(file.contents.toString('utf-8')) as Record<string, unknown>;
  } catch {
    return file;
  }
  const { $schema: _schema, provenance: _provenance, ...rest } = parsed;
  const fileDir = path.dirname(path.join(installDir, file.relPath));
  const document = {
    $schema: schemaRef(fileDir, schemaFile),
    ...(provenance === null ? {} : { provenance }),
    ...rest,
  };
  return { relPath: file.relPath, contents: Buffer.from(`${JSON.stringify(document, null, 2)}\n`) };
}

/**
 * Union of the pack's `dir` and each overlay root, layouts preserved. Missing
 * roots contribute nothing; on a path collision the later root wins (see
 * {@link FramePackRef.overlays}).
 */
async function collectPackFiles(pack: FramePackRef): Promise<PackFile[]> {
  const roots = [pack.dir, ...(pack.overlays ?? [])];
  const walked = await Promise.all(roots.map((root) => walk(root, '')));
  const byPath = new Map<string, PackFile>();
  for (const files of walked) {
    for (const file of files ?? []) {
      byPath.set(file.relPath, file);
    }
  }
  return [...byPath.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));
}

/** Returns `null` when `rootDir` itself does not exist; an empty array when it exists but has no pack files. */
async function walk(rootDir: string, relDir: string): Promise<PackFile[] | null> {
  const absDir = path.join(rootDir, relDir);
  let entries;
  try {
    entries = await fsp.readdir(absDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && relDir === '') {
      return null;
    }
    throw error;
  }
  const results = await Promise.all(
    entries.map(async (entry): Promise<PackFile[]> => {
      const relPath = relDir ? path.join(relDir, entry.name) : entry.name;
      if (entry.isDirectory()) {
        return (await walk(rootDir, relPath)) ?? [];
      }
      if (!entry.isFile()) {
        return [];
      }
      if (!PACK_FILE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
        return [];
      }
      const contents = await fsp.readFile(path.join(rootDir, relPath));
      return [{ relPath: toPosix(relPath), contents }];
    }),
  );
  return results.flat();
}
