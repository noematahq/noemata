import type { MergedPullRequest, ReleaseBranchPullRequest } from './release_github.mts';
import { RELEASE_LABELS, releaseLabels } from './release_labels.mts';

/** The line of a backport pull request's description that names the pull requests it carries. */
export function backportMarker(numbers: readonly number[]): string {
  return `<!-- backports: ${numbers.join(' ')} -->`;
}

/** The pull request numbers in the {@link backportMarker} of `body`. */
export function backportedNumbers(body: string): number[] {
  const marker = /<!-- backports:([\d ]*)-->/.exec(body);
  return marker === null ? [] : (marker[1]?.trim().split(/\s+/).filter(Boolean).map(Number) ?? []);
}

/** Where each pull request merged into `main` since a release stands for its release branch. */
export interface BackportPlan {
  /** Without exactly one release label. Their place in the pick order is unknown. */
  undecided: MergedPullRequest[];
  /** Labelled `patch` and carried by no backport pull request. */
  pending: MergedPullRequest[];
  /** Labelled `patch` and carried by an open backport pull request. */
  inFlight: MergedPullRequest[];
  /** The open backport pull request; `undefined` when none is open. */
  open: ReleaseBranchPullRequest | undefined;
}

/**
 * Sorts the pull requests merged into `main` since the release branch was cut.
 * A backport pull request names what it carries in its description
 * ({@link backportMarker}), which survives the squash of its commits.
 */
export function planBackports(options: {
  /** Merged into `main` after the release branch was cut, in merge order. */
  merged: readonly MergedPullRequest[];
  /** Every pull request against the release branch. */
  into: readonly ReleaseBranchPullRequest[];
}): BackportPlan {
  const { merged, into } = options;
  const carried = (state: ReleaseBranchPullRequest['state']) =>
    new Set(
      into
        .filter((pullRequest) => pullRequest.state === state)
        .flatMap((pr) => backportedNumbers(pr.body)),
    );
  const backported = carried('MERGED');
  const opened = carried('OPEN');
  const patches = merged.filter(
    ({ labels }) => releaseLabels(labels).length === 1 && labels.includes(RELEASE_LABELS.patch),
  );
  return {
    undecided: merged.filter(({ labels }) => releaseLabels(labels).length !== 1),
    pending: patches.filter(({ number }) => !backported.has(number) && !opened.has(number)),
    inFlight: patches.filter(({ number }) => !backported.has(number) && opened.has(number)),
    open: into.find(
      (pullRequest) =>
        pullRequest.state === 'OPEN' && backportedNumbers(pullRequest.body).length > 0,
    ),
  };
}

/** The reasons a patch release cannot be prepared yet, from the backport plan. */
export function backportProblems(base: string, plan: BackportPlan): string[] {
  const numbers = (pullRequests: readonly MergedPullRequest[]) =>
    pullRequests.map(({ number }) => `#${number}`).join(', ');
  return [
    ...(plan.undecided.length > 0
      ? [
          `${numbers(plan.undecided)} merged into \`main\` without exactly one of the labels ` +
            `\`${RELEASE_LABELS.patch}\` and \`${RELEASE_LABELS.nextMinor}\`. Label them.`,
        ]
      : []),
    ...(plan.pending.length > 0
      ? [`${numbers(plan.pending)} are not on \`${base}\`. Run \`pnpm release:backport\`.`]
      : []),
    ...(plan.open !== undefined
      ? [`The backport pull request #${plan.open.number} is open. Merge it first.`]
      : []),
  ];
}
