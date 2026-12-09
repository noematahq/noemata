import {
  PUBLISHED_FILES,
  type DraftFileLayer,
  type DraftResolution,
  type FileMutationResult,
} from '../file_layer/file_layer.ts';
import { isTombstone } from '../file_layer/tree.ts';
import { throwBulkErrors } from '../file_system/bulk_errors.ts';
import { StaleContentError } from '../file_system/file_errors.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import { classifyDraftPath } from './classify_draft_path.ts';
import type { PublicationConflict } from './classify_publication_path.ts';
import { DeploymentNotInitializedError } from './deployment_errors.ts';
import { type DraftState, readDraftState, unlistedPathsBehind } from './draft_state.ts';
import type { DeploymentHistory } from './deployment_history.ts';
import type { DeploymentRevision } from './deployment_revision.ts';

/**
 * One path of an update, with its hash in the draft and in the revision. A
 * hash is `null` when that side has no file at the path.
 */
export interface DraftUpdatePath {
  path: string;
  draft: string | null;
  revision: string | null;
}

export type DraftUpdateConflict = DraftUpdatePath & Pick<PublicationConflict, 'kind'>;

/** An update of a draft to the latest revision, as {@link planDraftUpdate} planned it. */
export interface DraftUpdatePlan {
  /** The revision the draft is updated to. */
  revision: DeploymentRevision;
  /**
   * The paths the draft takes from the revision. These are the changed paths
   * where the draft is `behind` (see `classifyPublicationPath`). For a
   * materialized draft, they also include the unchanged paths whose base
   * differs from the revision, and the revision's paths the draft has neither
   * a file nor a base for.
   */
  take: readonly DraftUpdatePath[];
  /**
   * The paths where the draft has the revision's version but another base.
   * The update records the revision's version as their base.
   */
  adopt: readonly DraftUpdatePath[];
  /** The paths the draft changed and the revision did not change since the draft's base. */
  kept: readonly DraftUpdatePath[];
  /**
   * Whether a `kept` path has a base other than the revision's version. A
   * changed pack keeps its members, and a member can be unchanged since an
   * older base.
   */
  keptOlderBases: boolean;
  /** The paths the draft and the revision both changed since the draft's base. */
  conflicts: readonly DraftUpdateConflict[];
  /** The sorted paths of the draft's local files. No revision includes them. */
  local: readonly string[];
}

/**
 * Plans a draft update to the target revision. Classifies each changed path by
 * its draft, base, and target hashes (see `classifyDraftPath`). A materialized
 * draft also takes target files whose base differs or that it does not hold.
 */
export async function planDraftUpdate(options: {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  signal: AbortSignal;
}): Promise<DraftUpdatePlan> {
  return planDraftUpdateOf(options.draft, await readDraftState(options));
}

/** As {@link planDraftUpdate}, over a state that the caller read. */
export function planDraftUpdateOf(draft: DraftFileLayer, state: DraftState): DraftUpdatePlan {
  const { listing, bases, base: snapshot } = state;
  const drafted = listing.published;
  const take: DraftUpdatePath[] = [];
  const adopt: DraftUpdatePath[] = [];
  const kept: DraftUpdatePath[] = [];
  let keptOlderBases = false;
  const conflicts: DraftUpdateConflict[] = [];
  for (const entry of drafted.values()) {
    const base = bases.get(entry.path);
    const path: DraftUpdatePath = {
      path: entry.path,
      draft: isTombstone(entry) ? null : entry.hash,
      revision: snapshot.content.entries.get(entry.path)?.hash ?? null,
    };
    const outcome = classifyDraftPath(state, entry);
    if (outcome === 'unchanged') {
      if (base !== path.revision) {
        adopt.push(path);
      }
    } else if (outcome === 'behind') {
      take.push(path);
    } else if (outcome === 'publish') {
      kept.push(path);
      keptOlderBases ||= (base ?? null) !== path.revision;
    } else {
      conflicts.push({ ...path, kind: outcome.conflict });
    }
  }
  if (draft.materialized) {
    // The paths the draft can hold, including the settings file that only synchronization writes.
    const held = createPathMatcher(draft.serves);
    const published = createPathMatcher(PUBLISHED_FILES);
    // The revision's version replaces an unchanged file, or the file is deleted when the revision
    // has no path.
    for (const { path, base, revision } of unlistedPathsBehind(draft, state)) {
      take.push({ path, draft: base, revision });
    }
    // A file without a base is listed as a change, so a revision path without a base is absent.
    for (const { path, hash } of snapshot.content.entries.values()) {
      if (
        !bases.has(path) &&
        !drafted.has(path) &&
        held(path) &&
        published(path) &&
        !isUnservedDotPath(path)
      ) {
        take.push({ path, draft: null, revision: hash });
      }
    }
  }
  return {
    revision: snapshot.revision,
    take,
    adopt,
    kept,
    keptOlderBases,
    conflicts,
    local: listing.local,
  };
}

/** The result of {@link applyDraftUpdate}. */
export interface DraftUpdateReport {
  revision: DeploymentRevision;
  /** The paths where the draft now has the revision's version. */
  taken: readonly DraftUpdatePath[];
  /** The paths the draft changed after the plan read them. The draft keeps its version of them. */
  skipped: readonly string[];
  kept: readonly DraftUpdatePath[];
  /** The conflicts the update did not resolve. */
  conflicts: readonly DraftUpdateConflict[];
}

/**
 * Applies a planned update with `DraftFileLayer.resolve`. Each `take` path
 * gets the revision's version, and the revision's version is recorded as
 * the base of each `adopt` path. A path the draft changed after the plan
 * read it keeps the draft's version. `conflicts` selects the side that every
 * conflict is resolved to, and `'keep'` leaves the conflicts unresolved. The
 * draft records the revision as its tracked revision, or no tracked revision
 * when a conflict stays unresolved, a path was skipped, or a kept path keeps
 * an older base.
 */
export async function applyDraftUpdate(options: {
  plan: DraftUpdatePlan;
  draft: DraftFileLayer;
  history: DeploymentHistory;
  conflicts: 'keep' | 'ours' | 'theirs';
  signal: AbortSignal;
}): Promise<DraftUpdateReport> {
  const { plan, draft, history, signal } = options;
  const side = options.conflicts;
  const paths: SidedResolution[] = [
    ...plan.take.map((path) => sided(path, 'theirs')),
    ...plan.adopt.map((path) => sided(path, 'ours')),
    ...(side === 'keep' ? [] : plan.conflicts.map((path) => sided(path, side))),
  ];
  const results = await draft.resolve(
    await resolutionsOf(paths, history, signal),
    plan.revision.id,
    signal,
  );
  // A `StaleContentError` means the path was written after the plan read it.
  // The path keeps its contents and is reported in `skipped`.
  throwBulkErrors(
    results.filter((result) => !('error' in result && StaleContentError.is(result.error))),
  );
  const skipped = new Set(
    paths.flatMap(({ path }, index) => ('error' in results[index]! ? [path] : [])),
  );
  // Every other path has the revision's version as its base now. A kept conflict, a skipped path,
  // and a kept pack member can keep an older base, so no revision has every unchanged version.
  const unresolved =
    skipped.size > 0 || plan.keptOlderBases || (side === 'keep' && plan.conflicts.length > 0);
  await draft.settle(
    { published: [], deleted: [], revision: { at: unresolved ? null : plan.revision.id } },
    signal,
  );
  const taken = [...plan.take, ...(side === 'theirs' ? plan.conflicts : [])];
  return {
    revision: plan.revision,
    taken: taken.filter((path) => !skipped.has(path.path)),
    skipped: [...skipped],
    kept: plan.kept,
    conflicts: side === 'keep' ? plan.conflicts : [],
  };
}

/**
 * One path resolved to a side. `ours` keeps the draft's version and records
 * the latest revision's hash as its base. `theirs` replaces the draft's
 * version with the latest revision's version.
 */
export interface DraftPathResolution {
  path: string;
  take: 'ours' | 'theirs';
  /**
   * The hash of the draft's file when the caller read it, or `null` when the
   * draft had no file at the path. A `theirs` resolution fails when the draft
   * has another version now.
   */
  expected: string | null;
}

/**
 * Resolves paths of a draft against the latest revision and returns one
 * outcome per path. A `theirs` resolution fails with `StaleContentError` when
 * the draft no longer has the `expected` version.
 */
export async function resolveDraftPaths(options: {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  paths: readonly DraftPathResolution[];
  signal: AbortSignal;
}): Promise<{ revision: DeploymentRevision; results: FileMutationResult[] }> {
  const { draft, history, signal } = options;
  const snapshot = await history.snapshot(signal);
  if (snapshot.revision === null) {
    throw new DeploymentNotInitializedError();
  }
  const paths = options.paths.map((path): SidedResolution => ({
    ...path,
    revision: snapshot.content.entries.get(path.path)?.hash ?? null,
  }));
  const resolutions = await resolutionsOf(paths, history, signal);
  return {
    revision: snapshot.revision,
    results: await draft.resolve(resolutions, snapshot.revision.id, signal),
  };
}

/**
 * A resolution with the hash of its path in the latest revision, or `null` when
 * the revision does not have the path.
 */
interface SidedResolution extends DraftPathResolution {
  revision: string | null;
}

function sided(path: DraftUpdatePath, take: 'ours' | 'theirs'): SidedResolution {
  return { path: path.path, take, expected: path.draft, revision: path.revision };
}

/**
 * Builds the resolutions of `paths`. It reads the revision's file for each
 * `theirs` path that the revision has.
 */
async function resolutionsOf(
  paths: readonly SidedResolution[],
  history: DeploymentHistory,
  signal: AbortSignal,
): Promise<DraftResolution[]> {
  const reads = paths.filter((path) => path.take === 'theirs' && path.revision !== null);
  const files = await history.read(
    reads.map((path) => ({ path: path.path, hash: path.revision! })),
    signal,
  );
  throwBulkErrors(files.map((result) => ('file' in result ? { success: result.file } : result)));
  const contents = new Map(
    files.flatMap((result) => ('file' in result ? [[result.file.path, result.file] as const] : [])),
  );
  return paths.map((path): DraftResolution =>
    path.take === 'ours'
      ? { ours: { path: path.path, base: path.revision } }
      : {
          theirs: {
            path: path.path,
            file: path.revision === null ? null : contents.get(path.path)!,
            expected: path.expected,
          },
        },
  );
}
