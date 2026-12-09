/** A branch that a push creates or updates, with the commit it will point at. */
export type PushedBranch = {
  /** The branch name on the remote, without `refs/heads/`. */
  branch: string;
  sha: string;
};

/** A pushed branch whose tree matches the passed ledger commit `passedAs`. */
export type PassedBranch = PushedBranch & { passedAs: string };

/** The gate action and the branches whose trees passed. */
export type PushVerdict = {
  passed: readonly PassedBranch[];
  next:
    | { skip: Record<string, never> }
    /** Only `HEAD` remains unpassed, so the gate can run on it. */
    | { gateHead: Record<string, never> }
    /** These unpassed commits are not `HEAD`, so the gate cannot verify them. */
    | { refuse: { unverified: readonly PushedBranch[] } };
};

const DELETED_SHA = /^0+$/;
const BRANCH_REF = 'refs/heads/';

/**
 * Returns the branches that the lines on a pre-push hook's stdin create or
 * update. A line is `<local ref> SP <local sha> SP <remote ref> SP <remote sha>`.
 * Tags, deletions, and lines of another shape are left out.
 */
export function parsePushedBranches(text: string): PushedBranch[] {
  return text.split('\n').flatMap((line) => {
    const [localRef, localSha, remoteRef, remoteSha, ...rest] = line.trim().split(' ');
    const valid = localRef && localSha && remoteRef && remoteSha && rest.length === 0;
    return valid && remoteRef.startsWith(BRANCH_REF) && !DELETED_SHA.test(localSha)
      ? [{ branch: remoteRef.slice(BRANCH_REF.length), sha: localSha }]
      : [];
  });
}

/**
 * Reads pushed branches from stdin. Returns `undefined` when the gate was not
 * started for a push or cannot determine whether Git started a push.
 *
 * With `hook`, `.githooks/pre-push` passed the flag and Git started this process
 * for a push. Git closes stdin after writing the refs, including when no refs
 * need updating. Without the flag, a git-started process waits up to `timeoutMs`
 * for stdin to close because Git also starts the gate from aliases and
 * `rebase --exec`; empty stdin does not identify a push in those cases.
 */
export async function readPushedBranches({
  hook,
  timeoutMs,
}: {
  hook: boolean;
  timeoutMs: number;
}): Promise<PushedBranch[] | undefined> {
  if (process.stdin.isTTY) {
    return hook ? [] : undefined;
  }
  const chunks: Buffer[] = [];
  const closed = await new Promise<boolean>((resolve) => {
    const timer = hook ? undefined : setTimeout(() => resolve(false), timeoutMs);
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    process.stdin.once('end', () => {
      clearTimeout(timer);
      resolve(true);
    });
    process.stdin.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  if (!closed) {
    process.stdin.destroy();
    return undefined;
  }
  const branches = parsePushedBranches(Buffer.concat(chunks).toString('utf8'));
  return hook || branches.length > 0 ? branches : undefined;
}

/**
 * Chooses whether to skip, run on `HEAD`, or refuse the push. `passedAs`
 * returns the ledger commit with a matching tree, or `undefined`. The gate can
 * run only on `HEAD` because its checks use the working tree.
 */
export function pushVerdict({
  branches,
  head,
  passedAs,
}: {
  branches: readonly PushedBranch[];
  head: string | undefined;
  passedAs: (sha: string) => string | undefined;
}): PushVerdict {
  const passed: PassedBranch[] = [];
  const unverified: PushedBranch[] = [];
  for (const branch of branches) {
    const commit = passedAs(branch.sha);
    if (commit === undefined) {
      unverified.push(branch);
    } else {
      passed.push({ ...branch, passedAs: commit });
    }
  }
  if (unverified.length === 0) {
    return { passed, next: { skip: {} } };
  }
  const others = unverified.filter(({ sha }) => sha !== head);
  return {
    passed,
    next: others.length === 0 ? { gateHead: {} } : { refuse: { unverified: others } },
  };
}
