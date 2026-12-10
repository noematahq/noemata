/** The branch of a released minor version, such as `release/0.2`. */
export const RELEASE_BRANCH = /^release\/\d+\.\d+$/;

/** What {@link snapshotVersion} computes a snapshot version from. */
export interface SnapshotVersionInput {
  /** The package's released version in `package.json`. */
  version: string;
  /** The checked-out branch, or `HEAD` when detached. */
  branch: string;
  /** The dist-tag the snapshot is published under. */
  tag: string;
  /** The commit the snapshot is built from. */
  commit: string;
}

/**
 * Returns the version of a snapshot: a prerelease of the release that the
 * branch leads to. A release branch leads to the next patch, and every other
 * branch leads to the next minor. For example, `0.2.1` gives
 * `0.2.2-canary-<commit>` on `release/0.2` and `0.3.0-canary-<commit>` on
 * `main`. A snapshot sorts above the current released version.
 */
export function snapshotVersion({ version, branch, tag, commit }: SnapshotVersionInput): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) {
    throw new Error(`${version} is not a released semver version`);
  }
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const next = RELEASE_BRANCH.test(branch)
    ? `${major}.${minor}.${patch + 1}`
    : `${major}.${minor + 1}.0`;
  return `${next}-${tag}-${commit}`;
}
