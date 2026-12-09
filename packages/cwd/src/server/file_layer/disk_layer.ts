import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Procedure } from '@noemata/std-types/procedure.ts';
import { throwBulkErrors } from '../../shared/file_system/bulk_errors.ts';
import type { File, FileEntry, FileRead } from '../../shared/file_system/file.ts';
import { contentKindForPath } from '../../shared/file_system/file_contents.ts';
import type { FileContents } from '../../shared/file_system/file_contents.ts';
import {
  FileDeletedError,
  FileNotFoundError,
  StaleContentError,
} from '../../shared/file_system/file_errors.ts';
import { hashFileContents } from '../../shared/file_system/file_hash.ts';
import {
  createPathMatcher,
  patternEnumerationRoot,
  splitPatternList,
} from '../../shared/file_system/path_pattern.ts';
import { isUnservedDotPath } from '../../shared/file_store/dot_path.ts';
import { isMachineLocalPath } from '../../shared/file_store/machine_local_path.ts';
import { isProjectConfigPath } from '../../shared/file_store/project_config_path.ts';
import { isSharedPath } from '../../shared/file_store/shared_path.ts';
import {
  DRAFT_FILES,
  DRAFT_WRITES,
  narrowScope,
  type DraftBases,
  type DraftFileLayer,
  type DraftPublication,
  type DraftResolution,
  type FileLayerListing,
  type FileLayerMutation,
  type FileMutationResult,
  type FileScope,
  type WatchableFileLayer,
} from '../../shared/file_layer/file_layer.ts';
import { listingToken } from '../../shared/file_layer/listing_token.ts';
import type { Tree, TreeEntry } from '../../shared/file_layer/tree.ts';
import type { RevisionReadResult } from '../../shared/working_directory/revision_working_directory.ts';
import type { PathChangeSource } from '../../shared/file_layer/path_change_source.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { passesThroughSymbolicLink } from '../working_directory/symbolic_links.ts';
import { TrackedPaths, type TrackedState } from './tracked_paths.ts';

export interface DiskLayerOptions {
  cwd: string;
  /**
   * Announces changes under `cwd`. With a source, the token is a change
   * counter and `list` answers `'unchanged'` without reading the disk. `null`
   * for a process that runs one command and starts no watcher; the layer then
   * reads the disk on every `list` and derives the token from the listing.
   */
  changes: PathChangeSource | null;
  /**
   * Whether the layer skips a path relative to `cwd`. It is called for
   * directories too, and a skipped directory is not entered. The layer always
   * skips machine-local paths (`.data` and env files), `.shared` paths, and
   * the project's config.
   */
  ignore: (path: string) => boolean;
  /** Ends the subscription to `changes`. */
  signal: AbortSignal;
}

interface HashedStat {
  mtimeMs: number;
  size: number;
  hash: string;
}

/** Matches a path pattern with a wildcard or a character class. */
const WILDCARD = /[*?[{]/;

/** Temporary files of `HostWorkingDirectory.write`, which exist only during a write. */
const TEMPORARY_FILE = /\.[0-9a-f-]{36}\.tmp$/;

/**
 * Treats files under `cwd` as a draft layer. `.data/tracked.json` stores the
 * draft's base hashes and the revision at which the checkout is materialized.
 * It lists files whose hashes differ from their bases, files without bases,
 * and tombstones for tracked paths missing from disk. A reader layers this
 * listing over the deployment at the tracked revision. {@link listAll} lists
 * every disk file for readers without a deployment layer.
 */
export class DiskLayer implements DraftFileLayer, WatchableFileLayer {
  readonly id = 'disk';
  readonly materialized = true;
  readonly serves = DRAFT_FILES;
  readonly writes = DRAFT_WRITES;
  private readonly cwd: string;
  private readonly files: HostWorkingDirectory;
  private readonly tracked: TrackedPaths;
  private readonly ignore: (path: string) => boolean;
  private readonly watched: boolean;
  /** Distinguishes this layer's tokens from those of a layer of an earlier server process, whose counter started at zero too. */
  private readonly lifetime = randomUUID();
  private readonly listeners = new Set<Procedure<[], void>>();
  /** A file is hashed again only when its modification time or size changed. */
  private readonly hashes = new Map<string, HashedStat>();
  private generation = 0;
  /** Serializes updates of `.data/tracked.json`, which are read-modify-write. */
  private tracking: Promise<void> = Promise.resolve();

  constructor(options: DiskLayerOptions) {
    this.cwd = path.resolve(options.cwd);
    // Case-insensitive matching also hides `.ENV` and `.GIT` on case-insensitive disks.
    this.files = new HostWorkingDirectory({
      cwd: this.cwd,
      hidden: (relative) => isMachineLocalPath(relative) || isUnservedDotPath(relative),
    });
    this.tracked = new TrackedPaths(this.cwd);
    this.ignore = options.ignore;
    this.watched = options.changes !== null;
    const unsubscribe = options.changes?.subscribe((paths) => {
      if (paths.some((path) => !this.skips(path))) {
        this.changed();
      }
    });
    if (unsubscribe !== undefined) {
      options.signal.addEventListener('abort', unsubscribe, { once: true });
    }
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    signal.throwIfAborted();
    // Read before the walk: a change during the walk leaves this token stale, and the next call lists again.
    const generation = this.generation;
    if (this.watched && known === this.watchToken(generation)) {
      return 'unchanged';
    }
    const [{ files, matches }, tracked] = await Promise.all([
      this.walk(scope, signal),
      this.tracked.read(),
    ]);
    const entries = new Map<string, TreeEntry>();
    for (const [path, entry] of files) {
      // Without a tracked revision, no revision has the unchanged files, so every file is listed.
      if (tracked.revision === null || tracked.paths.get(path) !== entry.hash) {
        entries.set(path, entry);
      }
    }
    // The walk covers every path the scope matches, so a tracked path without a file is absent on disk.
    for (const trackedPath of tracked.paths.keys()) {
      if (!files.has(trackedPath) && matches(trackedPath) && !this.skips(trackedPath)) {
        entries.set(trackedPath, { path: trackedPath, deleted: true });
      }
    }
    const tree = { entries };
    if (this.watched) {
      return { tree, token: this.watchToken(generation) };
    }
    const token = listingToken(tree);
    return token === known ? 'unchanged' : { tree, token };
  }

  /**
   * Lists every disk file selected by `scope`, without tombstones.
   */
  async listAll(scope: FileScope, signal: AbortSignal): Promise<Tree> {
    signal.throwIfAborted();
    return { entries: (await this.walk(scope, signal)).files };
  }

  /** Hashes every file on disk that `scope` selects. */
  private async walk(
    scope: FileScope,
    signal: AbortSignal,
  ): Promise<{ files: Map<string, FileEntry>; matches: (path: string) => boolean }> {
    // Narrowed by the paths the layer serves, so a pattern for a path the disk
    // never holds does not widen the walk.
    const served = narrowScope(scope, this.serves);
    const matches = served === null ? () => false : createPathMatcher(served);
    const paths = served === null ? [] : await this.scopeFiles(served);
    const hashed = await Promise.all(
      paths.filter(matches).map(async (relative) => ({
        path: relative,
        hash: await this.hash(relative),
      })),
    );
    signal.throwIfAborted();
    const files = new Map<string, FileEntry>();
    for (const entry of hashed) {
      if (entry.hash !== null) {
        files.set(entry.path, { path: entry.path, hash: entry.hash });
      }
    }
    return { files, matches };
  }

  async read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    return Promise.all(
      entries.map(async (entry): Promise<RevisionReadResult> => {
        try {
          const file = await this.files.read({ path: entry.path }, signal);
          if (entry.hash !== null && file.hash !== entry.hash) {
            return { error: new FileNotFoundError(`${entry.path} (${entry.hash})`) };
          }
          return { file };
        } catch (error) {
          if (FileNotFoundError.is(error) && (await this.tracked.read()).paths.has(entry.path)) {
            return { error: new FileDeletedError(entry.path) };
          }
          return { error: error instanceof Error ? error : new Error(String(error)) };
        }
      }),
    );
  }

  async apply(mutations: readonly FileLayerMutation[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (mutations.length === 0) {
      return;
    }
    const deleted = mutations.flatMap((mutation): [string, string | null][] =>
      'delete' in mutation ? [[mutation.delete.path, mutation.base ?? null]] : [],
    );
    const written = mutations.flatMap((mutation): [string, string][] =>
      'write' in mutation && typeof mutation.base === 'string'
        ? [[mutation.write.path, mutation.base]]
        : [],
    );
    try {
      // Track a deleted path first, so a crash between the two steps leaves a tombstone and not a reappearing file.
      await this.track(deleted);
      const results = await this.files.bulk(
        mutations.map((mutation) =>
          'write' in mutation
            ? { write: { ...mutation.write, condition: { always: {} } } }
            : { delete: { path: mutation.delete.path, condition: { always: {} } } },
        ),
        false,
        signal,
      );
      throwBulkErrors(results);
      // Track a written path after the write, because a tracked path that is absent on disk is a tombstone.
      await this.track(written);
    } finally {
      this.changed();
    }
  }

  async bases(signal: AbortSignal): Promise<DraftBases> {
    signal.throwIfAborted();
    await this.tracking;
    const { paths: tracked } = await this.tracked.read();
    return new Map([...tracked].filter((entry): entry is [string, string] => entry[1] !== null));
  }

  async revision(signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted();
    await this.tracking;
    return (await this.tracked.read()).revision;
  }

  async settle(publication: DraftPublication, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const { published, deleted, revision } = publication;
    let written = false;
    try {
      await this.updateTracked((state) => {
        const next =
          'at' in revision
            ? revision.at
            : state.revision === revision.moved.from
              ? revision.moved.to
              : null;
        if (published.length === 0 && deleted.length === 0 && next === state.revision) {
          return false;
        }
        written = true;
        for (const path of deleted) {
          state.paths.delete(path);
        }
        for (const { path, hash } of published) {
          state.paths.set(path, hash);
        }
        state.revision = next;
      });
    } finally {
      // The watcher skips `.data`, so `changed` is called here. A path removed from the tracked
      // paths is no longer a tombstone, which changes the listing.
      if (written) {
        this.changed();
      }
    }
  }

  /**
   * Writes or deletes the file of each `theirs` resolution when the disk still
   * has `expected`, and then tracks each resolved path at its new base. A path
   * whose new base is `null` is removed from the tracked paths. Its file is
   * then an addition, and its absence is not a tombstone. A resolution against
   * a revision other than the tracked revision clears the tracked revision.
   */
  async resolve(
    resolutions: readonly DraftResolution[],
    revision: string,
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    signal.throwIfAborted();
    if (resolutions.length === 0) {
      return [];
    }
    const results = await Promise.all(
      resolutions.map(async (resolution): Promise<FileMutationResult> => {
        if ('ours' in resolution) {
          return { success: {} };
        }
        try {
          await this.take(resolution.theirs, signal);
          return { success: {} };
        } catch (error) {
          return { error: error instanceof Error ? error : new Error(String(error)) };
        }
      }),
    );
    try {
      await this.updateTracked((state) => {
        const { paths: tracked } = state;
        resolutions.forEach((resolution, index) => {
          if ('error' in results[index]!) {
            return;
          }
          // The new base is `revision`'s version, which differs from the tracked revision's.
          if (state.revision !== revision) {
            state.revision = null;
          }
          const [path, base] =
            'ours' in resolution
              ? [resolution.ours.path, resolution.ours.base]
              : [resolution.theirs.path, resolution.theirs.file?.hash ?? null];
          if (base === null) {
            tracked.delete(path);
          } else {
            tracked.set(path, base);
          }
        });
      });
    } finally {
      this.changed();
    }
    return results;
  }

  watch(listener: Procedure<[], void>): Procedure<[], void> {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Writes the deployment's version of a path to disk, or deletes the file, when
   * the disk still has `expected`.
   */
  private async take(
    { path, file, expected }: { path: string; file: File | null; expected: string | null },
    signal: AbortSignal,
  ): Promise<void> {
    if (file !== null && file.hash !== expected) {
      await this.files.write(
        {
          path,
          contents: file.contents,
          hash: file.hash,
          condition: expected === null ? { ifAbsent: {} } : { ifMatch: expected },
        },
        signal,
      );
      return;
    }
    if (file === null && expected !== null) {
      await this.files.delete({ path, condition: { ifMatch: expected } }, signal);
      return;
    }
    // Here `expected` is the deployment's version, so the disk needs no change when it
    // still has `expected`.
    const actual = await this.hash(path);
    if (actual !== expected) {
      throw new StaleContentError(path, expected, actual);
    }
  }

  private watchToken(generation: number): string {
    return `watch:${this.lifetime}:${generation}`;
  }

  private changed(): void {
    this.generation += 1;
    this.listeners.forEach((listener) => listener());
  }

  /**
   * Tracks each path that is not tracked yet at its base. The base is the hash
   * that the layers below have for the path, or `null` for a deletion without
   * a known base.
   */
  private track(bases: readonly (readonly [string, string | null])[]): Promise<void> {
    if (bases.length === 0) {
      return Promise.resolve();
    }
    return this.updateTracked(({ paths: tracked }) => {
      const untracked = bases.filter(([path]) => !tracked.has(path));
      for (const [path, base] of untracked) {
        tracked.set(path, base);
      }
      return untracked.length > 0;
    });
  }

  /**
   * Updates `.data/tracked.json` after the previous updates finish. Each update is
   * a read-modify-write.
   */
  private updateTracked(change: (state: TrackedState) => boolean | void): Promise<void> {
    const update = this.tracking.then(() => this.tracked.update(change));
    this.tracking = update.catch(() => {});
    return update;
  }

  private skips(relative: string): boolean {
    return (
      isMachineLocalPath(relative) ||
      isUnservedDotPath(relative) ||
      isSharedPath(relative) ||
      isProjectConfigPath(relative) ||
      TEMPORARY_FILE.test(relative) ||
      this.ignore(relative)
    );
  }

  /**
   * The files that `scope` may select, before matching. A pattern without
   * wildcards, such as the root deployment settings file, is checked directly,
   * so it does not widen the walk of the other patterns to the whole directory.
   */
  private async scopeFiles(scope: FileScope): Promise<string[]> {
    const { positive } = splitPatternList(scope);
    const globs = positive.filter((pattern) => WILDCARD.test(pattern));
    const literals = positive.filter((pattern) => !WILDCARD.test(pattern) && !this.skips(pattern));
    const [walked, found] = await Promise.all([
      globs.length === 0 ? [] : this.enumerate(patternEnumerationRoot({ patterns: globs })),
      Promise.all(
        literals.map(async (relative) => ((await this.isFile(relative)) ? [relative] : [])),
      ).then((lists) => lists.flat()),
    ]);
    return [...new Set([...walked, ...found])];
  }

  private async isFile(relative: string): Promise<boolean> {
    const full = path.join(this.cwd, ...relative.split('/'));
    if (await passesThroughSymbolicLink(this.cwd, full)) {
      return false;
    }
    const stat = await fs.stat(full).catch((error: unknown) => {
      if (isErrnoCode(error, 'ENOENT') || isErrnoCode(error, 'ENOTDIR')) {
        return null;
      }
      throw error;
    });
    return stat?.isFile() ?? false;
  }

  /** Every file under the `root` subdirectory of `cwd` that the layer does not skip, as `/`-separated paths relative to `cwd`. */
  private async enumerate(root: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (relative: string): Promise<void> => {
      const entries = await fs
        .readdir(path.join(this.cwd, ...relative.split('/')), { withFileTypes: true })
        .catch((error: unknown) => {
          if (isErrnoCode(error, 'ENOENT') || isErrnoCode(error, 'ENOTDIR')) {
            return [];
          }
          throw error;
        });
      await Promise.all(
        entries.map(async (entry) => {
          const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
          if (this.skips(child)) {
            return;
          }
          if (entry.isDirectory()) {
            await walk(child);
          } else if (entry.isFile()) {
            found.push(child);
          }
        }),
      );
    };
    // The walk does not descend into linked directories; `readdir` follows a
    // link only at the root.
    const linked =
      root !== '' &&
      (await passesThroughSymbolicLink(this.cwd, path.join(this.cwd, ...root.split('/'))));
    if (!linked && (root === '' || !this.skips(root))) {
      await walk(root);
    }
    return found;
  }

  /** `null` when the file disappeared between the walk and the read. */
  private async hash(relative: string): Promise<string | null> {
    const full = path.join(this.cwd, ...relative.split('/'));
    try {
      const stat = await fs.stat(full);
      const cached = this.hashes.get(relative);
      if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached.hash;
      }
      const hash = hashFileContents(await readContents(full, relative));
      this.hashes.set(relative, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
      return hash;
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) {
        this.hashes.delete(relative);
        return null;
      }
      throw error;
    }
  }
}

async function readContents(full: string, relative: string): Promise<FileContents> {
  if (contentKindForPath(relative) === 'binary') {
    const buffer = await fs.readFile(full);
    return { binary: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) };
  }
  return { string: await fs.readFile(full, 'utf-8') };
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
