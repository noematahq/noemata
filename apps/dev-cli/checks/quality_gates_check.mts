import { gitLine, gitSucceeds, readGateMarker, short, writeGateMarker } from './git_state.mts';

/**
 * The pre-push quality-gates check requires a stamp for every pushed commit
 * from Claude Code (`CLAUDECODE`) or Codex (`NOEMATA_AGENT=codex`). Human and CI
 * pushes are not gated. Unknown environments fail open because this check is
 * advisory, not a security boundary.
 */
export const QUALITY_GATES_MARKER = 'quality-gates.marker';

/** The marker keeps this many of the most recently stamped commits. */
const STAMP_CAPACITY = 50;

/** The command that records the reviewed commit, named in every rejection message. */
const MARK_COMMAND = 'pnpm gates:mark';

export type QualityGateInput = {
  /** True only for Claude Code or Codex pushes; human/CI pushes are not gated. */
  enforced: boolean;
  /** Newest stamped ancestor, or the latest stamp when no ancestor exists. */
  gated: string | undefined;
  /** Commit being checked, if resolvable. */
  head: string | undefined;
  /**
   * Commits between `gated` and `head`, or undefined when `gated` is not an
   * ancestor of `head`. Only meaningful when both commits are known.
   */
  commitsSinceGate: number | undefined;
};

/** Whether a command is running inside a supported coding-agent harness. */
export function isAgentEnvironment(env: NodeJS.ProcessEnv): boolean {
  return env.CLAUDECODE === '1' || env.NOEMATA_AGENT === 'codex';
}

/**
 * Returns a rejection reason with the next step, or undefined when the commit
 * may proceed. Returns undefined when enforcement is off or the commit is
 * unknown.
 */
export function evaluateQualityGate({
  enforced,
  gated,
  head,
  commitsSinceGate,
}: QualityGateInput): string | undefined {
  if (!enforced || !head) {
    return undefined;
  }
  if (!gated) {
    return (
      'the quality-gates skill has not been run against this commit. Invoke the skill, ' +
      `confirm each gate, then run \`${MARK_COMMAND}\`.`
    );
  }
  if (gated === head) {
    return undefined;
  }
  if (commitsSinceGate !== undefined) {
    const commits = commitsSinceGate === 1 ? '1 commit has' : `${commitsSinceGate} commits have`;
    return (
      `quality-gates ran against ${short(gated)}, and ${commits} landed since. Re-assess ` +
      `those commits against the gates and run \`${MARK_COMMAND}\`; re-invoke the skill only ` +
      `if the checklist is no longer in context.`
    );
  }
  return (
    `quality-gates last ran against ${short(gated)}, which is not an ancestor of ` +
    `${short(head)} — the branch was rewritten, or the gate ran elsewhere. Invoke the skill ` +
    `against this commit, then run \`${MARK_COMMAND}\`.`
  );
}

/** Returns commits stamped by `pnpm gates:mark`, oldest first. */
export function readStampedCommits(): string[] {
  return (readGateMarker(QUALITY_GATES_MARKER) ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Adds `commits` after `stamped`, removes duplicates, and keeps the newest
 * {@link STAMP_CAPACITY} commits. */
export function mergeStamps(stamped: readonly string[], commits: readonly string[]): string[] {
  return [...stamped.filter((commit) => !commits.includes(commit)), ...commits].slice(
    -STAMP_CAPACITY,
  );
}

/** Adds `commits` to the marker and returns whether every commit was recorded. */
export function stampCommits(commits: readonly string[]): boolean {
  writeGateMarker(QUALITY_GATES_MARKER, mergeStamps(readStampedCommits(), commits).join('\n'));
  const stamped = readStampedCommits();
  return commits.every((commit) => stamped.includes(commit));
}

/** Stamps `to` when `from` is already stamped. */
export function carryStamp(from: string, to: string): void {
  if (readStampedCommits().includes(from)) {
    stampCommits([to]);
  }
}

/** Evaluates the gate for a pushed commit. Reason to block, or undefined. */
export function checkQualityGate(commit: string | undefined): string | undefined {
  const enforced = isAgentEnvironment(process.env);
  const stamped = readStampedCommits();
  if (!enforced || commit === undefined || stamped.includes(commit)) {
    return undefined;
  }
  // Use the newest stamped ancestor to count unreviewed commits.
  const ancestor = stamped
    .toReversed()
    .find((candidate) => gitSucceeds(['merge-base', '--is-ancestor', candidate, commit]));
  const count =
    ancestor === undefined
      ? NaN
      : Number(gitLine(['rev-list', '--count', `${ancestor}..${commit}`]));
  return evaluateQualityGate({
    enforced,
    gated: ancestor ?? stamped.at(-1),
    head: commit,
    commitsSinceGate: Number.isInteger(count) ? count : undefined,
  });
}
