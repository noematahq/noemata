/**
 * Release labels for pull requests against `main`. Each such pull request
 * carries exactly one. `pnpm release:backport` picks `patch` pull requests
 * onto the latest release branch.
 */
export const RELEASE_LABELS = {
  /** The change ships in the next patch release and is cherry-picked onto the latest release branch. */
  patch: 'patch',
  /** Ships in the next minor release only. */
  nextMinor: 'next-minor',
} as const;

/** Returns the release labels found in `labels`. A decided pull request has exactly one. */
export function releaseLabels(labels: readonly string[]): string[] {
  const known: readonly string[] = Object.values(RELEASE_LABELS);
  return labels.filter((label) => known.includes(label));
}
