import { resolveCommit, short } from './git_state.mts';
import { QUALITY_GATES_MARKER, stampCommits } from './quality_gates_check.mts';

/**
 * Records that the `quality-gates` checklist was confirmed against the current
 * HEAD, for the pre-push guard in `quality_gates_check.mts` to read. Run as the
 * last step of the skill, once every gate-driven fix is committed: the stamp
 * names HEAD as it stands, so a commit made afterwards leaves the push blocked.
 * `--stack <branch> …` stamps each branch tip for `pnpm push-stack`. The
 * marker retains earlier stamps so one review can cover a stack.
 *
 * The readers fail open; this script does not. Writing the stamp is its whole
 * job, and reporting success without it would leave the next push blocked for no
 * visible reason.
 */
const stackIndex = process.argv.indexOf('--stack');
const refs = stackIndex === -1 ? ['HEAD'] : process.argv.slice(stackIndex + 1);
if (refs.length === 0) {
  process.stderr.write('Usage: pnpm gates:mark [--stack <branch> …]\n');
  process.exit(2);
}

const commits = refs.map((ref) => {
  const commit = resolveCommit(ref);
  if (commit === undefined) {
    process.stderr.write(`Cannot resolve ${ref} — no quality-gates review recorded.\n`);
    process.exit(1);
  }
  return commit;
});

if (!stampCommits(commits)) {
  process.stderr.write(
    `Could not write ${QUALITY_GATES_MARKER} under the git dir — the push stays blocked.\n`,
  );
  process.exit(1);
}

for (const [index, commit] of commits.entries()) {
  process.stdout.write(
    `Recorded quality-gates review for ${short(commit)}${refs[index] === 'HEAD' ? '' : ` (${refs[index]})`}.\n`,
  );
}
