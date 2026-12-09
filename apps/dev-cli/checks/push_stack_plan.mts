import { parseArgs } from 'node:util';
import { short } from './git_state.mts';

/** The arguments of `pnpm push-stack`. */
export type PushStack = { branches: string[]; remote: string; push: boolean };

/** The outcome for one branch in the stack. */
export type BranchOutcome =
  /** Its tree was already in the ledger. */
  | 'passed_before'
  /** The gate ran and passed. */
  | 'gated'
  /** The gate or the rebase onto the parent failed. */
  | 'failed'
  /** A branch below it failed. */
  | 'not_run';

export type BranchRow = {
  branch: string;
  outcome: BranchOutcome;
  /** Seconds the gate took; `null` when the gate did not run. */
  seconds: number | null;
  /** The tip before the run. */
  before: string;
  /** The tip after the run: a rebase onto the parent or a fixup commit moves it. */
  after: string;
};

export const PUSH_STACK_USAGE =
  'Usage: pnpm push-stack [--remote <name>] [--no-push] <bottom branch> … <top branch>\n' +
  'Gates each branch bottom-up, rebases the branches above a fixup commit, and pushes\n' +
  'the branches that passed with one atomic `git push --force-with-lease`.\n';

/** Parses the arguments of `pnpm push-stack`, or returns `undefined` when they are invalid. */
export function parsePushStackArgs(argv: readonly string[]): PushStack | undefined {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        remote: { type: 'string', default: 'origin' },
        'no-push': { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch {
    return undefined;
  }
  const branches = parsed.positionals;
  if (branches.length === 0 || new Set(branches).size !== branches.length) {
    return undefined;
  }
  return { branches, remote: parsed.values.remote, push: !parsed.values['no-push'] };
}

/** Whether an outcome lets the branch be pushed. */
export function passedOutcome(outcome: BranchOutcome): boolean {
  return outcome === 'gated' || outcome === 'passed_before';
}

const OUTCOME_LABELS: Record<BranchOutcome, string> = {
  passed_before: 'passed before',
  gated: 'gated',
  failed: 'FAILED',
  not_run: 'not run',
};

/** Formats a bottom-first summary, marking branches that passed and were pushed. */
export function formatStackSummary(rows: readonly BranchRow[], pushed: boolean): string {
  const width = Math.max(...rows.map(({ branch }) => branch.length));
  return rows
    .map(({ branch, outcome, seconds, before, after }) => {
      const time = seconds === null ? '' : ` in ${seconds.toFixed(1)}s`;
      const moved = before === after ? short(after) : `${short(before)} → ${short(after)}`;
      const sent = pushed && passedOutcome(outcome) ? '  pushed' : '';
      return `${branch.padEnd(width)}  ${(OUTCOME_LABELS[outcome] + time).padEnd(22)} ${moved}${sent}`;
    })
    .join('\n');
}

/**
 * Returns whether `git push --porcelain --dry-run` would change a remote ref. A
 * ref line is `<flag>\t<from>:<to>\t<summary>`, and the flag `=` means up to
 * date.
 */
export function pushChangesRefs(porcelain: string): boolean {
  return porcelain.split('\n').some((line) => {
    const [flag, refs] = line.split('\t');
    return flag !== undefined && refs !== undefined && flag !== '=';
  });
}
