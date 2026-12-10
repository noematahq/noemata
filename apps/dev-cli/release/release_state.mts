import { planBackports, type BackportPlan } from './backport_plan.mts';
import { PUBLISHABLE } from './publishable_packages.mts';
import { compareVersions, latestReleaseBranch } from './release_branches.mts';
import { ReleaseError } from './release_errors.mts';
import { capture, run, succeeds } from './release_exec.mts';
import { mergedPullRequests, pullRequestsInto, type MergedPullRequest } from './release_github.mts';

/** Fetches `main`, every release branch, and the tags from `origin`. */
export function fetchReleaseRefs(cwd: string): void {
  run(
    'git',
    [
      ...['fetch', '--tags', 'origin'],
      ...['+refs/heads/main:refs/remotes/origin/main'],
      ...['+refs/heads/release/*:refs/remotes/origin/release/*'],
    ],
    { cwd },
  );
}

/** The release branch that receives patches; `undefined` before the first release. */
export function patchBranch(cwd: string): string | undefined {
  return latestReleaseBranch(
    capture(
      'git',
      ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/release'],
      {
        cwd,
      },
    ).split('\n'),
  );
}

/**
 * The release branch a command works on: `requested`, or the branch that
 * receives patches.
 *
 * @throws {ReleaseError} when `origin` has no such branch.
 */
export function resolvePatchBranch(cwd: string, requested: string | undefined): string {
  const base = requested ?? patchBranch(cwd);
  if (base === undefined) {
    throw new ReleaseError('`origin` has no `release/<major>.<minor>` branch.');
  }
  if (!succeeds('git', ['rev-parse', '--verify', '--quiet', `origin/${base}`], { cwd })) {
    throw new ReleaseError(`\`origin\` has no branch \`${base}\`.`);
  }
  return base;
}

/** Reads from GitHub which pull requests merged into `main` since `base` was cut are on it. */
export function readBackportPlan(cwd: string, base: string): BackportPlan {
  const cut = capture('git', ['merge-base', 'origin/main', `origin/${base}`], { cwd });
  const since = capture('git', ['show', '--no-patch', '--format=%cs', cut], { cwd });
  // The position of each commit that `main` gained since the cut, oldest first.
  const onMain = new Map(
    capture('git', ['rev-list', '--reverse', `${cut}..origin/main`], { cwd })
      .split('\n')
      .map((commit, index) => [commit, index] as const),
  );
  const position = ({ mergeCommit }: MergedPullRequest) => onMain.get(mergeCommit) ?? -1;
  return planBackports({
    merged: mergedPullRequests(cwd, since)
      .filter((pullRequest) => position(pullRequest) !== -1)
      .sort((a, b) => position(a) - position(b)),
    into: pullRequestsInto(cwd, base),
  });
}

/** A release commit on a release branch whose versions `main` does not have yet. */
export interface OutstandingForwardPort {
  /** The latest commit of `base` that wrote changelogs: the commit of its last release. */
  commit: string;
  /** The packages whose version on `base` is ahead of `main`, as `name version`. */
  ahead: string[];
}

/**
 * The patch release of `base` that `main` lacks, or `undefined` when `main`
 * has every version of `base`. Without the forward-port, the changesets of the
 * patch release stay pending on `main` and the next minor release lists them
 * again.
 */
export function outstandingForwardPort(
  cwd: string,
  base: string,
): OutstandingForwardPort | undefined {
  const version = (ref: string, manifestPath: string) =>
    (JSON.parse(capture('git', ['show', `${ref}:${manifestPath}`], { cwd })) as { version: string })
      .version;
  const ahead = PUBLISHABLE.flatMap(({ name, manifestPath }) => {
    const released = version(`origin/${base}`, manifestPath);
    return compareVersions(released, version('origin/main', manifestPath)) > 0
      ? [`${name} ${released}`]
      : [];
  });
  if (ahead.length === 0) {
    return undefined;
  }
  const commit = capture(
    'git',
    ['log', '-1', '--format=%H', `origin/${base}`, '--', ':(glob)**/CHANGELOG.md'],
    { cwd },
  );
  return { commit, ahead };
}
