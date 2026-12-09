import type { Procedure } from '@noemata/std-types/procedure.ts';
import type { File, FileEntry, FileRead } from '../file_system/file.ts';
import type { FileDeleteOptions, FileWriteOptions } from '../file_system/file_operation.ts';
import { MACHINE_LOCAL_FILE_PATTERNS } from '../file_store/machine_local_path.ts';
import { LOCAL_FILE_PATTERNS } from '../file_store/local_path.ts';
import { PROJECT_CONFIG_PATTERNS } from '../file_store/project_config_path.ts';
import { SHARED_FILE_PATTERNS } from '../file_store/shared_path.ts';
import { DEPLOYMENT_SETTINGS_PATH } from '../deployment/deployment_settings.ts';
import {
  patternCovers,
  patternsMayIntersect,
  splitPatternList,
} from '../file_system/path_pattern.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import type { Tree, TreeEntry } from './tree.ts';

/** Selects the paths of a listing. `patterns` and `exclude` use the file-store pattern subset. */
export interface FileScope {
  patterns: string[];
  exclude: string[];
}

export const ALL_FILES: FileScope = { patterns: ['**/*'], exclude: [] };

/** The paths that no draft or revision holds: shared, machine-local, and CLI-managed project config. */
const UNPUBLISHED_FILE_PATTERNS = [
  ...SHARED_FILE_PATTERNS,
  ...MACHINE_LOCAL_FILE_PATTERNS,
  ...PROJECT_CONFIG_PATTERNS,
];

/**
 * The paths a draft can contain: every publishable or local file. The scope
 * excludes shared state, which a file-store area serves through its own layer.
 * It also excludes machine-local state (`.data` and env files) and the project
 * config managed by the CLI. Working directories do not serve these paths.
 * Globs cannot express the dot-path rule, so the layers also refuse paths that
 * `isUnservedDotPath` matches.
 */
export const DRAFT_FILES: FileScope = {
  patterns: ['**/*'],
  exclude: UNPUBLISHED_FILE_PATTERNS,
};

/**
 * The paths a draft accepts writes for through a working directory:
 * {@link DRAFT_FILES} without the deployment settings file. The CLI writes
 * that file from the project config, and draft updates such as
 * `noemata fetch` take it from a revision.
 */
export const DRAFT_WRITES: FileScope = {
  patterns: ['**/*'],
  exclude: [...UNPUBLISHED_FILE_PATTERNS, DEPLOYMENT_SETTINGS_PATH],
};

/** The paths a published revision holds: the draft's paths without the local ones, and the deployment settings file. */
export const PUBLISHED_FILES: FileScope = {
  patterns: ['**/*'],
  exclude: [...UNPUBLISHED_FILE_PATTERNS, ...LOCAL_FILE_PATTERNS],
};

/**
 * Returns `null` when the scopes cannot select a common path. Otherwise,
 * returns a scope that selects every path accepted by both scopes and no path
 * outside `scope`. The result may select paths outside `serves`, so callers
 * must filter listed paths by `serves`. For each intersecting pair of positive
 * patterns, it keeps a pattern that covers the other, or the `scope` pattern
 * when neither covers the other. The result excludes both scopes' negated
 * patterns. `patternsMayIntersect` treats unsupported pattern pairs as
 * possible intersections.
 */
export function narrowScope(scope: FileScope, serves: FileScope): FileScope | null {
  const left = splitPatternList(scope);
  const right = splitPatternList(serves);
  const exclude = [...new Set([...left.negated, ...right.negated])];
  const positive = (list: string[]) => (list.length === 0 ? ['**'] : list);
  const excluded = (pattern: string) => exclude.some((negated) => patternCovers(negated, pattern));
  const patterns = new Set<string>();
  for (const wanted of positive(left.positive)) {
    for (const served of positive(right.positive)) {
      if (patternsMayIntersect(wanted, served) && !excluded(wanted) && !excluded(served)) {
        patterns.add(patternCovers(wanted, served) ? served : wanted);
      }
    }
  }
  return patterns.size === 0 ? null : { patterns: [...patterns], exclude };
}

export interface FileLayerListing {
  tree: Tree<TreeEntry>;
  /** Identifies the state of the layer. Two listings of one scope with equal tokens hold equal trees. */
  token: string;
}

/**
 * An unconditional change to a writable layer. The working directory checks
 * `ifMatch` and `ifAbsent` against its tree of every layer before it calls
 * `apply`, because a layer cannot see the entries of the layers below it.
 *
 * `base` is the hash that the layers below have for the path, or `null` when
 * they have no file at the path. A draft layer records it as the path's base
 * (see `DraftFileLayer.bases`). The working directory sets `base` only on a
 * change to a draft layer that has neither an entry nor a tombstone for the
 * path.
 */
export type FileLayerMutation =
  { write: File; base?: string | null } | { delete: { path: string }; base?: string | null };

/** A change to a working directory, with the condition that guards it. */
export type FileMutation = { write: FileWriteOptions } | { delete: FileDeleteOptions };

/** The path a write or delete mutation changes. */
export function fileMutationPath(
  mutation: { write: { path: string } } | { delete: { path: string } },
): string {
  return 'write' in mutation ? mutation.write.path : mutation.delete.path;
}

/** The outcome of one mutation. A failed condition is a `StaleContentError`. */
export type FileMutationResult = { success: {} } | { error: Error };

/**
 * One source of files in a working directory. A working directory resolves a
 * path against its layers in order, and the first layer that holds an entry or
 * a tombstone for the path decides the result.
 */
export interface FileLayer {
  readonly id: string;
  /**
   * The paths the layer can hold. A working directory skips the layer when
   * `serves` cannot intersect the directory scope. It lists other layers with
   * the directory scope narrowed by {@link narrowScope}.
   */
  readonly serves: FileScope;
  /** `known` is the token of the caller's previous listing of the same scope. */
  list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing>;
  /**
   * Reads the contents at each entry: at its hash, as a listing of this layer
   * returned it, or the current contents of the path when the hash is `null`.
   * A path the layer does not hold, or holds at another hash, is a
   * `FileNotFoundError`. Results keep the order of `entries`.
   */
  read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]>;
}

/**
 * A layer that takes writes. The working directory sends a mutation to the
 * first layer whose `writes` scope selects its path, so the scopes of the
 * layers of one working directory decide which layer holds which path.
 */
export interface WritableFileLayer extends FileLayer {
  /** The paths this layer accepts. */
  readonly writes: FileScope;
  /**
   * Applies every mutation or throws; several failures are collected into an
   * `AggregateError`. A delete leaves a tombstone, so the path stays deleted
   * when a lower layer holds it.
   */
  apply(mutations: readonly FileLayerMutation[], signal: AbortSignal): Promise<void>;
}

/**
 * Maps each path of a draft to its base. The base is the hash of the published
 * version that the draft's change started from, or `null` when the deployment
 * did not have the path. A path that is missing from the map has no known
 * base.
 */
export type DraftBases = ReadonlyMap<string, string | null>;

/**
 * The revision a draft is materialized at after a settlement: every path the
 * draft did not change has that revision's version.
 * - `at` records the revision, or no revision when it is `null`.
 * - `moved` records `to` when the draft is at `from`, and no revision
 *   otherwise. A checkout behind `from` keeps older versions of the paths the
 *   deployment changed since, so no single revision has its unchanged files.
 */
export type SettledRevision = { at: string | null } | { moved: { from: string; to: string } };

/** The files, deletions, and revision that one publication or update settles a draft at. */
export interface DraftPublication {
  /** The draft's files that the revision includes, with the hash the revision published. */
  published: readonly FileEntry[];
  /** The paths that the draft deleted and that the revision does not include. */
  deleted: readonly string[];
  revision: SettledRevision;
}

/**
 * One path of a draft resolved to one side:
 * - `ours` keeps the draft's version and records `base` as the path's base.
 *   `base` is the deployment's hash of the path, or `null` when the
 *   deployment has no file at the path.
 * - `theirs` sets the draft's version to the deployment's `file`, or deletes
 *   the path when `file` is `null`. It applies only when the draft still has
 *   `expected`, which is the hash of the draft's file, or `null` when the
 *   draft has no file at the path. Afterwards, the path matches the
 *   deployment and is no longer a change.
 */
export type DraftResolution =
  | { ours: { path: string; base: string | null } }
  | { theirs: { path: string; file: File | null; expected: string | null } };

/**
 * The writable layer of one draft over a deployment, such as the disk of a
 * checkout or a user's rows in a file store. The layer lists the paths the
 * draft changed, as entries and tombstones, and records the base of each. A
 * publication compares each base with the draft and the served revision.
 */
export interface DraftFileLayer extends WritableFileLayer {
  /**
   * Whether the draft stores a copy of every path of the revision it is at,
   * like the disk of a checkout, so an update writes the revision's files into
   * it. A store draft stores only its changes and reads every other path from
   * the deployment. Every draft lists only its changes.
   */
  readonly materialized: boolean;
  bases(signal: AbortSignal): Promise<DraftBases>;
  /**
   * The revision the draft is materialized at: the tracked revision of a
   * checkout. `null` for a draft that reads its unchanged paths from the
   * deployment, and for a checkout that no fetch, update, or publication has
   * written.
   */
  revision(signal: AbortSignal): Promise<string | null>;
  /**
   * Records the published revision as the base of the paths that the
   * publication took from the draft, and `publication.revision` as the
   * revision the draft is materialized at.
   */
  settle(publication: DraftPublication, signal: AbortSignal): Promise<void>;
  /**
   * Applies each resolution against the revision `revision` and returns one
   * outcome per resolution. A `theirs` resolution fails with
   * `StaleContentError` when the draft no longer has `expected`. A
   * materialized draft at another revision is then at no single revision.
   */
  resolve(
    resolutions: readonly DraftResolution[],
    revision: string,
    signal: AbortSignal,
  ): Promise<FileMutationResult[]>;
}

/**
 * A layer that checks the conditions of its writes itself: a coordinator, whose
 * writes are compare-and-swap, a store that checks a condition next to the
 * write, or the HTTP layer of the browser, whose server holds every layer.
 * The working directory passes the conditions through untouched.
 */
export interface ConditionCheckingFileLayer extends FileLayer {
  /** The paths this layer accepts. */
  readonly writes: FileScope;
  /** Applies each mutation whose condition holds and reports each outcome, in the order of `mutations`. */
  mutate(mutations: readonly FileMutation[], signal: AbortSignal): Promise<FileMutationResult[]>;
}

export type FileLayerWithWrites = WritableFileLayer | ConditionCheckingFileLayer;

/**
 * A layer that lists files with their contents. Use `listFiles` when a caller
 * needs each selected file's contents from the listing. A separate `list`
 * and `read` can fail with `FileNotFoundError` if a file changes between calls.
 */
export interface ContentListingFileLayer extends FileLayer {
  /**
   * Returns the files selected by `scope`, with each file's contents and hash
   * from the same read. A replaced file has the version returned by that read;
   * a deleted file is absent. Storage that includes contents in its listing
   * reads all files in one call.
   */
  listFiles(scope: FileScope, signal: AbortSignal): Promise<File[]>;
}

export interface WatchableFileLayer extends FileLayer {
  /** Calls `listener` after the state of the layer changed. The listener lists the layer to learn what changed. */
  watch(listener: Procedure<[], void>): Procedure<[], void>;
}

export function isWatchable(layer: FileLayer): layer is WatchableFileLayer {
  return 'watch' in layer;
}

export function takesWrites(layer: FileLayer): layer is FileLayerWithWrites {
  return 'writes' in layer;
}

export function isDraftFileLayer(layer: FileLayer): layer is DraftFileLayer {
  return 'bases' in layer && 'settle' in layer;
}

export function checksConditions(layer: FileLayer): layer is ConditionCheckingFileLayer {
  return 'mutate' in layer;
}
