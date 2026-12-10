import { ReleaseError } from './release_errors.mts';
import { capture } from './release_exec.mts';

/** A merged pull request. The repository squashes, so it is one commit on its target. */
export interface MergedPullRequest {
  number: number;
  title: string;
  labels: string[];
  /** The commit the merge created on `main`. */
  mergeCommit: string;
  /** ISO 8601 time of the merge. */
  mergedAt: string;
}

/** A pull request against a release branch. */
export interface ReleaseBranchPullRequest {
  number: number;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  body: string;
  /** The head branch. */
  head: string;
  url: string;
}

/** `gh pr list` returns at most this many pull requests per query. */
const LIMIT = 1000;

function list<T>(cwd: string, args: readonly string[], fields: string): T[] {
  const found = JSON.parse(
    capture('gh', ['pr', 'list', ...args, '--limit', String(LIMIT), '--json', fields], { cwd }),
  ) as T[];
  if (found.length >= LIMIT) {
    throw new ReleaseError(`\`gh pr list ${args.join(' ')}\` returned ${LIMIT} pull requests.`);
  }
  return found;
}

/**
 * The pull requests merged on or after `since`, a `YYYY-MM-DD` date, into any
 * branch. A pull request merged as part of a stack keeps its parent branch as
 * its base on GitHub, although its commit is on `main`, so callers select by
 * `mergeCommit`.
 */
export function mergedPullRequests(cwd: string, since: string): MergedPullRequest[] {
  return list<{
    number: number;
    title: string;
    labels: { name: string }[];
    mergeCommit: { oid: string };
    mergedAt: string;
  }>(
    cwd,
    ['--state', 'merged', '--search', `merged:>=${since}`],
    'number,title,labels,mergeCommit,mergedAt',
  ).map(({ labels, mergeCommit, ...pullRequest }) => ({
    ...pullRequest,
    labels: labels.map(({ name }) => name),
    mergeCommit: mergeCommit.oid,
  }));
}

/** Every pull request against `base`, whatever its state. */
export function pullRequestsInto(cwd: string, base: string): ReleaseBranchPullRequest[] {
  return list<{
    number: number;
    state: ReleaseBranchPullRequest['state'];
    body: string;
    headRefName: string;
    url: string;
  }>(cwd, ['--state', 'all', '--base', base], 'number,state,body,headRefName,url').map(
    ({ headRefName, ...pullRequest }) => ({ ...pullRequest, head: headRefName }),
  );
}
