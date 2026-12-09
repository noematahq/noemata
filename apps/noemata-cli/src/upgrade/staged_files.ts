import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { File, FileEntry } from '@noemata/cwd/file_system';
import { DRAFT_FILES, type FileLayer } from '@noemata/cwd/file_layer';
import { isTombstone } from '@noemata/cwd/file_layer/tree';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { checkoutLayer } from '@noemata/cwd/host/checkout_layer';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { installFramePacks, type FramePackInstallEntry } from '../init/install_frame_packs.ts';
import { writePackGitignore } from '../init/pack_gitignore.ts';
import { framePackPaths, readFramePackManifest } from '../init/frame_pack_paths.ts';
import { AuthoredFileError } from './helpers/authored_file_error.ts';
import { readLegacyPackBase } from './legacy_pack_base.ts';
import { FILE_SCRIPTS, migrateFiles, WORKSPACE_SCRIPTS } from './migration_registry.ts';

/** Reads one captured listing and rejects files changed while they were being read. */
export async function readUpgradeFiles(layer: FileLayer, signal: AbortSignal): Promise<File[]> {
  const listed = await layer.list(DRAFT_FILES, null, signal);
  if (listed === 'unchanged') {
    return [];
  }
  const entries: FileEntry[] = [...listed.tree.entries.values()].filter(
    (entry): entry is FileEntry => !isTombstone(entry),
  );
  const results = await layer.read(entries, signal);
  return results.map((result) => {
    if ('error' in result) {
      throw result.error;
    }
    return result.file;
  });
}

export interface UpgradeFileSource {
  schemaVersion: number;
  migrations: readonly string[];
}

/** A disposable disk draft isolates pack installation and migration writes from the workspace. */
export async function stageUpgradeFiles(options: {
  files: readonly File[];
  completed: readonly string[];
  schemaVersion: number;
  /** Per-file bases distinguish a current draft edit from an old checkout after a shared upgrade. */
  sources?: ReadonlyMap<string, UpgradeFileSource>;
  /** Served files establish publication bases, including workspace deletions. */
  publicationBase: readonly File[];
  packs: FramePackInstallEntry[];
  /** Local install bases, verified against served files when a pack lacks a published manifest. */
  workspace: string;
  signal: AbortSignal;
}) {
  const { files, signal } = options;
  const packs = options.packs.filter((pack) =>
    files.some((file) => file.path.startsWith(`@frames/${pack.packDir}/`)),
  );
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'noemata-upgrade-'));
  try {
    const disk = new HostWorkingDirectory({ cwd: directory });
    const results = await disk.bulk(
      files.map((file) => ({ write: { ...file, condition: { always: {} } } })),
      false,
      signal,
    );
    for (const result of results) {
      if ('error' in result) {
        throw result.error;
      }
    }
    const publishedManifests = new Set<string>();
    // A shared pack's published manifest is its recorded upstream base.
    await Promise.all(
      packs.map(async (pack) => {
        const manifest = files.find((file) => file.path === `@frames/${pack.packDir}/.pack.json`);
        let contents =
          manifest !== undefined && 'string' in manifest.contents ? manifest.contents.string : null;
        if (
          contents === null &&
          options.publicationBase.some((file) => file.path.startsWith(`@frames/${pack.packDir}/`))
        ) {
          contents = await readLegacyPackBase(
            options.workspace,
            pack.packDir,
            options.publicationBase,
          );
        }
        if (contents === null) {
          const source = path.join(
            framePackPaths(options.workspace, pack.packDir).cacheDir,
            '.pack.json',
          );
          try {
            contents = await fs.readFile(source, 'utf8');
          } catch (error) {
            if (!(
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 'ENOENT'
            )) {
              throw error;
            }
          }
        }
        if (manifest !== undefined || contents !== null) {
          publishedManifests.add(pack.packDir);
        }
        if (contents !== null) {
          const { cacheDir } = framePackPaths(directory, pack.packDir);
          await fs.mkdir(cacheDir, { recursive: true });
          await fs.writeFile(path.join(cacheDir, '.pack.json'), contents);
        }
      }),
    );
    const draft = checkoutDraft(directory, signal);
    await draft.settle(
      { published: options.publicationBase, deleted: [], revision: { at: null } },
      signal,
    );
    // Preserve edited pack files. Validation reports any preserved file that cannot be served.
    await installFramePacks(packs, directory, { report: false, localChanges: 'keep' });
    await Promise.all(
      packs.map(async (pack) => {
        const published = `@frames/${pack.packDir}/.pack.json`;
        if (files.some((file) => file.path === `@frames/${pack.packDir}/.gitignore`)) {
          const manifest = await readFramePackManifest(directory, pack.packDir);
          await writePackGitignore(
            framePackPaths(directory, pack.packDir).installDir,
            manifest?.files.map(({ path }) => path) ?? [],
          );
        }
        if (publishedManifests.has(pack.packDir)) {
          const { cacheDir } = framePackPaths(directory, pack.packDir);
          await fs.copyFile(path.join(cacheDir, '.pack.json'), path.join(directory, published));
        }
      }),
    );
    const installed = await readUpgradeFiles(checkoutLayer(draft), signal);
    const sourceHashes = new Map<string, string>(
      (
        await Promise.all(
          packs.map(async (pack) => {
            const manifest = await readFramePackManifest(directory, pack.packDir);
            return (manifest?.files ?? []).map(
              (file) => [`@frames/${pack.packDir}/${file.path}`, file.sha256] as const,
            );
          }),
        )
      ).flat(),
    );
    // File scripts use each file's completion; workspace scripts run once with
    // the workspace completion and the complete file list.
    const converted = installed.map((file) =>
      sourceHashes.get(file.path) === file.hash
        ? file
        : migrateFiles(
            [file],
            options.sources?.get(file.path)?.migrations ?? options.completed,
            options.sources?.get(file.path)?.schemaVersion ?? options.schemaVersion,
            FILE_SCRIPTS,
          )[0]!,
    );
    const migrated = migrateFiles(
      converted,
      options.completed,
      options.schemaVersion,
      WORKSPACE_SCRIPTS,
    );
    const before = new Map(installed.map((file) => [file.path, file]));
    const kept = new Set(migrated.map(({ path }) => path));
    // Include the recorded base so publication applies the deletion to the deployment file.
    const bases = await draft.bases(signal);
    await draft.apply(
      [
        ...migrated
          .filter((file) => before.get(file.path)?.hash !== file.hash)
          .map((file) => ({ write: file })),
        ...installed
          .filter(({ path }) => !kept.has(path))
          .map(({ path }) => {
            const base = bases.get(path);
            return base === undefined ? { delete: { path } } : { delete: { path }, base };
          }),
      ],
      signal,
    );
    return {
      directory,
      draft,
      files: migrated,
      async recordPackBases(workspace: string) {
        await Promise.all(
          packs.map(async (pack) => {
            const destination = framePackPaths(workspace, pack.packDir).cacheDir;
            await fs.mkdir(destination, { recursive: true });
            await fs.copyFile(
              path.join(framePackPaths(directory, pack.packDir).cacheDir, '.pack.json'),
              path.join(destination, '.pack.json'),
            );
          }),
        );
      },
      async [Symbol.asyncDispose]() {
        await fs.rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    if (AuthoredFileError.is(error)) {
      const source = files.find((file) => file.path === error.file.path) ?? error.file;
      throw error.atSource({ ...source, path: path.resolve(options.workspace, source.path) });
    }
    throw error;
  }
}
