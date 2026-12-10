import { RELEASE_BRANCH } from './snapshot_version.mts';

/** Compares two released versions, such as `0.2.1` and `0.10.0`, by their numeric parts. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let index = 0; index < 3; index += 1) {
    const difference = (left?.[index] ?? 0) - (right?.[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * The release branch of the latest minor release among `branches`, such as
 * `release/0.10` from `release/0.9` and `release/0.10`. Only that branch
 * receives patches. Names that are not release branches are ignored.
 */
export function latestReleaseBranch(branches: readonly string[]): string | undefined {
  return branches
    .filter((branch) => RELEASE_BRANCH.test(branch))
    .sort((a, b) => compareVersions(a.slice('release/'.length), b.slice('release/'.length)))
    .at(-1);
}
