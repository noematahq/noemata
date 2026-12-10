import { ReleaseError } from './release_errors.mts';
import { capture, runQuietly } from './release_exec.mts';

/** The commits that `git cherry-pick -x` recorded as the source of the commits in `range`. */
export function pickedCommits(cwd: string, range: string): Set<string> {
  return new Set(
    [
      ...capture('git', ['log', '--format=%B', range], { cwd }).matchAll(
        /^\(cherry picked from commit ([0-9a-f]{40})\)$/gm,
      ),
    ].flatMap((match) => (match[1] === undefined ? [] : [match[1]])),
  );
}

/**
 * The changesets that `commit` adds with a bump other than `patch`. A release
 * branch receives patch releases only.
 */
export function nonPatchChangesets(cwd: string, commit: string): string[] {
  return capture(
    'git',
    [
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '--diff-filter=A',
      '-r',
      commit,
      '--',
      '.changeset',
    ],
    { cwd },
  )
    .split('\n')
    .filter((file) => file.endsWith('.md'))
    .filter((file) => {
      const [, frontmatter = ''] = capture('git', ['show', `${commit}:${file}`], { cwd }).split(
        /^---$/m,
      );
      return /:\s*(minor|major)\s*$/m.test(frontmatter);
    });
}

/**
 * Cherry-picks `commit` onto the checked-out branch and records its source.
 *
 * @throws {ReleaseError} when the pick stops on a conflict. The pick stays in
 * progress for the operator to resolve.
 */
export function cherryPick(cwd: string, commit: string, retry: string): void {
  try {
    runQuietly('git', ['cherry-pick', '-x', '--keep-redundant-commits', commit], { cwd });
  } catch (error) {
    throw new ReleaseError(
      `The cherry-pick of ${commit.slice(0, 12)} stopped in ${cwd}. Resolve the conflict there, run ` +
        `\`git cherry-pick --continue\`, then run \`${retry}\` again. ` +
        `\`git cherry-pick --abort\` gives the pick up.\n\n${ReleaseError.is(error) ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
