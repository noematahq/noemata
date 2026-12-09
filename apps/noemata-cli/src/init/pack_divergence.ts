/**
 * Which of three versions of a pack file differ, and what the pack install should do
 * about it. Kept separate from the installer so the decision is a pure function
 * of three hashes, testable without a filesystem.
 */

export interface PackFileHashes {
  /**
   * The bytes Noemata last installed — the merge base. `null` when no base has
   * been recorded for this file: a pack we have never installed, or one
   * materialized by something other than this installer.
   */
  shippedOld: string | null;
  /** What is on disk now. `null` when the file is absent (never written, or the user deleted it). */
  onDisk: string | null;
  /**
   * What the current integration source would install. `null` when the source no
   * longer ships this file — an upstream deletion, which is just another way for
   * upstream to have changed it, so it needs no separate verdict.
   */
  shippedNew: string | null;
}

/**
 * How a single pack file stands relative to its base. {@link resolvePackFileAction}
 * maps it to what the install does.
 */
export type PackFileVerdict =
  /** On disk, matching the base, and upstream hasn't moved. Nothing to do. */
  | { unchanged: {} }
  /** Never installed and not present. A plain first install. */
  | { install: {} }
  /**
   * Present, but with no retained base, so we cannot tell whose bytes these are.
   * Seed the base from the current source and leave the file alone; the next
   * upstream change to it produces a real verdict instead of a guess.
   */
  | { adopt: {} }
  /** Untouched locally, changed upstream. A clean update. */
  | { upstreamOnly: {} }
  /** Changed (or deleted) locally, unchanged upstream — so nothing actually collides. */
  | { localOnly: { deleted: boolean } }
  /** Changed (or deleted) locally *and* changed upstream. A genuine conflict. */
  | { conflict: { deleted: boolean } };

/**
 * Classify one pack file from its three hashes.
 *
 * The load-bearing distinction is `localOnly` vs `conflict`: a local edit only
 * becomes a conflict when upstream touches the same file. Without that split,
 * every edit would collide on every install.
 */
export function classifyPackFile(hashes: PackFileHashes): PackFileVerdict {
  const { shippedOld, onDisk, shippedNew } = hashes;

  if (shippedOld === null) {
    return onDisk === null ? { install: {} } : { adopt: {} };
  }

  const upstreamMoved = shippedNew !== shippedOld;
  // A missing file is a local change (the user deleted what we installed) unless
  // we never had it. Grouped with edits so deletions get the same protection.
  const locallyChanged = onDisk !== shippedOld;

  if (!locallyChanged) {
    return upstreamMoved ? { upstreamOnly: {} } : { unchanged: {} };
  }

  const deleted = onDisk === null;
  return upstreamMoved ? { conflict: { deleted } } : { localOnly: { deleted } };
}

/** What the pack install does with a file. */
export type PackFileAction =
  /**
   * Make the file match the current source — write `shipped_new`, or delete the
   * file when the source no longer ships it. The installer picks which, since
   * that follows from the source rather than from the divergence.
   */
  | { applyUpstream: {} }
  /** Leave the file exactly as it is. */
  | { keep: {} };

/**
 * What an install does with a file the user changed or deleted. An integration
 * install uses `overwrite`: the integration owns the files its pack ships, pack
 * files are gitignored, and an edit that survived would be invisible to git and
 * lost on the next upstream change. A workspace upgrade uses `keep`, so its
 * validation reports an edited pack file that the upgraded build cannot serve.
 */
export type PackLocalChanges = 'overwrite' | 'keep';

/**
 * Map a verdict to an action.
 *
 * `adopt` writes nothing: with no recorded base there is no way to tell an
 * untouched install from an edited one, so the base is seeded instead.
 */
export function resolvePackFileAction(
  verdict: PackFileVerdict,
  localChanges: PackLocalChanges,
): PackFileAction {
  if ('unchanged' in verdict || 'adopt' in verdict) {
    return { keep: {} };
  }
  if ('install' in verdict || 'upstreamOnly' in verdict) {
    return { applyUpstream: {} };
  }
  return localChanges === 'overwrite' ? { applyUpstream: {} } : { keep: {} };
}
