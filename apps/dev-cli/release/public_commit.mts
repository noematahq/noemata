import { capture } from './release_exec.mts';

/** The commit that a release adds to the public repository. */
export interface PublicCommit {
  commit: string;
  /** Whether `origin/main` of the clone already is this commit. */
  pushed: boolean;
}

/**
 * Creates a commit in the public repository clone with the tree of
 * `releaseCommit` and the clone's `origin/main` as its sole parent. The commit
 * uses the parent commit's author and is checked out on `main`.
 *
 * Repeated calls reuse the commit. `pushed` is true when `origin/main` already
 * has the release tree.
 */
export function preparePublicCommit(options: {
  clone: string;
  /** The development repository, which holds `releaseCommit`. */
  source: string;
  /** A commit that a ref of `source` points at. */
  releaseCommit: string;
  message: string;
}): PublicCommit {
  const { clone, source, releaseCommit, message } = options;
  const git = (...args: string[]) => capture('git', args, { cwd: clone });
  git('fetch', '--quiet', '--depth', '1', source, releaseCommit);
  const tree = git('rev-parse', 'FETCH_HEAD^{tree}');
  const tip = git('rev-parse', 'origin/main');
  const checkOut = (commit: string) => git('checkout', '--quiet', '-B', 'main', commit);
  if (git('rev-parse', `${tip}^{tree}`) === tree) {
    checkOut(tip);
    return { commit: tip, pushed: true };
  }
  const head = git('rev-parse', 'HEAD');
  // An earlier run created the commit and stopped before the push.
  if (
    git('rev-list', '--parents', '-n', '1', head) === `${head} ${tip}` &&
    git('rev-parse', `${head}^{tree}`) === tree
  ) {
    return { commit: head, pushed: false };
  }
  const [name, email] = git('log', '-1', '--format=%an%n%ae', tip).split('\n');
  const commit = capture('git', ['commit-tree', tree, '-p', tip, '-m', message], {
    cwd: clone,
    env: {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    },
  });
  checkOut(commit);
  return { commit, pushed: false };
}
