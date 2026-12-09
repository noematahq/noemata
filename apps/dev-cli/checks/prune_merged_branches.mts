import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { rootDir } from './git_state.mts';
import { fetchMergedHeadRefs, sanitizedGitEnv } from './pr_state_check.mts';

/**
 * `pnpm git:prune-branches` — deletes local branches whose PR on GitHub is
 * merged. Read-only against remote data (`gh pr list`), destructive locally.
 *
 * Scope: branches with no worktree. A merged branch still checked out in a
 * worktree is reported and skipped — teardown of that worktree (killing its
 * dev processes and dropping its file-store database) is the job of
 * `pnpm worktree:remove`.
 *
 * A closed-unmerged PR is left alone: it may be reopened. Only `MERGED` is
 * final enough to justify deleting the branch. The pre-push guard in
 * `pre_push.mts` still refuses new pushes to a closed PR's branch.
 *
 * Safety: `git branch -D` is force-delete, so a local branch whose tip does not
 * match the PR's merged head SHA (rebased, follow-up commits, or a fresh branch
 * that reused a merged PR's name) is skipped by default with a "diverged" note.
 * Pass `--force` to prune diverged branches too; `--dry-run` reports what
 * would happen without touching anything.
 *
 * Every subprocess runs with GIT_* stripped from the env, so children discover
 * the repository from cwd rather than following a stale GIT_DIR inherited from
 * a hook or wrapper — see `sanitizedGitEnv`.
 */
const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
});
const dryRun = values['dry-run'] === true;
const force = values.force === true;

const env = sanitizedGitEnv();

function gitCapture(args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: rootDir, env, encoding: 'utf8' });
  } catch {
    return undefined;
  }
}

const currentBranchName =
  gitCapture(['symbolic-ref', '--quiet', '--short', 'HEAD'])?.trim() || undefined;

type LocalBranch = {
  name: string;
  objectName: string;
  worktreePath: string | undefined;
};

function listLocalBranches(): LocalBranch[] {
  const stdout = gitCapture([
    'for-each-ref',
    '--format=%(refname:short)%09%(objectname)%09%(worktreepath)',
    'refs/heads/',
  ]);
  if (stdout === undefined) {
    return [];
  }
  const branches: LocalBranch[] = [];
  for (const line of stdout.split('\n')) {
    if (line.length === 0) {
      continue;
    }
    const [name, objectName, worktreePath] = line.split('\t');
    if (name === undefined || objectName === undefined) {
      continue;
    }
    branches.push({
      name,
      objectName,
      worktreePath:
        worktreePath !== undefined && worktreePath.length > 0 ? worktreePath : undefined,
    });
  }
  return branches;
}

function deleteBranch(name: string): { ok: true } | { ok: false; reason: string } {
  try {
    execFileSync('git', ['branch', '-D', name], {
      cwd: rootDir,
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return { ok: true };
  } catch (error) {
    const stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : String(error);
    return { ok: false, reason: stderr };
  }
}

process.stdout.write('Fetching merged PRs from GitHub…\n');
const merged = fetchMergedHeadRefs();
if (merged.byBranch.size === 0) {
  process.stdout.write(
    'No merged PRs reported by `gh` (or `gh` refused to answer). ' +
      'Check that `gh auth status` succeeds, then try again.\n',
  );
  process.exit(1);
}

if (merged.truncated) {
  process.stdout.write(
    `⚠  Reached the merged-PR fetch limit (${merged.byBranch.size}). Older merged branches ` +
      'may be missing from this run — raise the limit in `fetchMergedHeadRefs` and rerun ' +
      'to prune the tail.\n\n',
  );
}

const branches = listLocalBranches();
const targets = branches.filter((branch) => merged.byBranch.has(branch.name));
if (targets.length === 0) {
  process.stdout.write(
    `No local branch matches a merged PR (${branches.length} local branches, ${merged.byBranch.size} merged PRs).\n`,
  );
  process.exit(0);
}

const deleted: string[] = [];
const skippedCurrent: string[] = [];
const skippedWorktree: { name: string; worktreePath: string }[] = [];
const skippedDiverged: { name: string; localTip: string; mergedOid: string }[] = [];
const failed: { name: string; reason: string }[] = [];

for (const branch of targets) {
  if (branch.name === currentBranchName) {
    skippedCurrent.push(branch.name);
    continue;
  }
  if (branch.worktreePath !== undefined) {
    skippedWorktree.push({ name: branch.name, worktreePath: branch.worktreePath });
    continue;
  }
  const mergedOid = merged.byBranch.get(branch.name);
  if (!force && mergedOid !== undefined && mergedOid !== branch.objectName) {
    skippedDiverged.push({ name: branch.name, localTip: branch.objectName, mergedOid });
    continue;
  }
  if (dryRun) {
    deleted.push(branch.name);
    continue;
  }
  const result = deleteBranch(branch.name);
  if (result.ok) {
    deleted.push(branch.name);
  } else {
    failed.push({ name: branch.name, reason: result.reason });
  }
}

const verb = dryRun ? 'Would delete' : 'Deleted';
if (deleted.length > 0) {
  process.stdout.write(`\n${verb} ${deleted.length} branch(es):\n`);
  for (const name of deleted) {
    process.stdout.write(`  ${name}\n`);
  }
}

if (skippedDiverged.length > 0) {
  process.stdout.write(
    `\nSkipped ${skippedDiverged.length} branch(es) whose local tip differs from the merged head ` +
      `— they carry commits the PR did not merge. Inspect them, then rerun with \`--force\` to ` +
      `delete anyway:\n`,
  );
  for (const { name, localTip, mergedOid } of skippedDiverged) {
    process.stdout.write(
      `  ${name}  local ${localTip.slice(0, 12)}  merged ${mergedOid.slice(0, 12)}\n`,
    );
  }
}

if (skippedWorktree.length > 0) {
  process.stdout.write(
    `\nSkipped ${skippedWorktree.length} branch(es) still checked out in a worktree — ` +
      `run \`pnpm worktree:remove\` on each first (drops its database and kills its dev processes):\n`,
  );
  for (const { name, worktreePath } of skippedWorktree) {
    process.stdout.write(`  ${name}  (${worktreePath})\n`);
  }
}

if (skippedCurrent.length > 0) {
  process.stdout.write(
    `\nSkipped the current branch (${skippedCurrent.join(', ')}) — switch away and rerun to delete it.\n`,
  );
}

if (failed.length > 0) {
  process.stdout.write(`\n${failed.length} branch(es) refused deletion:\n`);
  for (const { name, reason } of failed) {
    process.stdout.write(`  ${name}: ${reason}\n`);
  }
  process.exit(1);
}

if (
  deleted.length === 0 &&
  skippedWorktree.length === 0 &&
  skippedCurrent.length === 0 &&
  skippedDiverged.length === 0
) {
  process.stdout.write('Nothing to prune.\n');
}
