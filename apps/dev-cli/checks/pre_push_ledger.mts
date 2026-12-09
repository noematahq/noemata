import { readFileSync } from 'node:fs';
import path from 'node:path';
import { collectChangedFiles } from '@noemata/changed-files/collect_changed_files';
import { safeJSONParse } from '@noemata/std/safe_json_parse.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import { gitCommonDir, gitLine, gitSucceeds, rootDir } from './git_state.mts';

/**
 * Stores commits that passed the pre-push gate. All worktrees in the repository
 * share this ledger. A later run compares `HEAD` with the usable passing commit
 * whose tree differs in the fewest files.
 */
const LEDGER_FILE = 'noemata-pre-push-ledger.jsonl';

/** The ledger keeps this many of the most recent entries. */
const LEDGER_CAPACITY = 200;

/** A run compares at most this many of the most recent usable entries with `HEAD`. */
const MAX_CANDIDATES = 20;

/** One pre-push run that passed every step. */
export type LedgerEntry = {
  /** The commit the run verified: `HEAD`, or the fixup commit the gate made. */
  commit: string;
  /** The tree of {@link LedgerEntry.commit}. */
  tree: string;
  /** The configured base of the run: `origin/main` or `NOEMATA_PRE_PUSH_BASE`. */
  base: string;
  /**
   * Whether the commit the run compared with had passed as well: a commit on
   * `origin/main`, or a commit from a complete entry. An incomplete entry comes
   * from a stacked run whose parent branch never passed the gate. It serves
   * only runs with the same configured base.
   */
  complete: boolean;
};

/** The commit a run compares `HEAD` with, tree to tree. */
export type Comparison = {
  commit: string;
  /** Whether the commit passed the gate completely. A run that passes records this value. */
  complete: boolean;
  /** The number of files that differ between {@link Comparison.commit} and `HEAD`. */
  changedFiles: number;
  /** True for a ledger entry, false for the merge base of the configured base and `HEAD`. */
  fromLedger: boolean;
};

function isLedgerEntry(value: unknown): value is LedgerEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.commit === 'string' &&
    typeof entry.tree === 'string' &&
    typeof entry.base === 'string' &&
    typeof entry.complete === 'boolean'
  );
}

/** Parses the ledger's JSON lines in order, dropping lines that are not entries. */
export function parseLedger(text: string): LedgerEntry[] {
  return text
    .split('\n')
    .map((line) => safeJSONParse(line))
    .filter(isLedgerEntry);
}

/** Appends `entry` and keeps the most recent {@link LEDGER_CAPACITY} entries. */
export function appendToLedger(entries: readonly LedgerEntry[], entry: LedgerEntry): string {
  return [...entries, entry]
    .slice(-LEDGER_CAPACITY)
    .map((kept) => `${JSON.stringify(kept)}\n`)
    .join('');
}

/**
 * Returns the entries a run with `configuredBase` may compare with, newest
 * first and one per tree.
 */
export function usableEntries(
  entries: readonly LedgerEntry[],
  configuredBase: string,
): LedgerEntry[] {
  const trees = new Set<string>();
  return entries.toReversed().filter((entry) => {
    if (!(entry.complete || entry.base === configuredBase) || trees.has(entry.tree)) {
      return false;
    }
    trees.add(entry.tree);
    return true;
  });
}

/** A commit the run may compare with. */
export type Candidate = Omit<Comparison, 'changedFiles'>;

/**
 * Returns the candidate with the fewest changed files. On a tie a complete
 * candidate wins over an incomplete one, and otherwise the earlier candidate
 * wins. A candidate Git cannot compare is skipped. Returns `undefined` when no
 * candidate can be compared.
 */
export function chooseComparison(
  candidates: readonly Candidate[],
  countChangedFiles: (commit: string) => number | undefined,
): Comparison | undefined {
  let best: Comparison | undefined;
  for (const candidate of candidates) {
    const changedFiles = countChangedFiles(candidate.commit);
    if (changedFiles === undefined) {
      continue;
    }
    if (
      best === undefined ||
      changedFiles < best.changedFiles ||
      (changedFiles === best.changedFiles && candidate.complete && !best.complete)
    ) {
      best = { ...candidate, changedFiles };
      if (changedFiles === 0 && candidate.complete) {
        break;
      }
    }
  }
  return best;
}

function ledgerPath(): string | undefined {
  const commonDir = gitCommonDir();
  return commonDir === undefined ? undefined : path.join(commonDir, LEDGER_FILE);
}

/** Reads the ledger, oldest first. A missing or unreadable ledger is empty. */
export function readLedger(): LedgerEntry[] {
  const file = ledgerPath();
  if (file === undefined) {
    return [];
  }
  try {
    return parseLedger(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/** Records a passing run. The checks lock serializes ledger writers. */
export async function recordInLedger(entry: LedgerEntry): Promise<void> {
  const file = ledgerPath();
  if (file === undefined) {
    return;
  }
  try {
    await writeFileIfChanged(file, appendToLedger(readLedger(), entry));
  } catch {
    // A ledger that can't be written makes later runs compare with the configured base.
  }
}

/** The tree of `commit`, or `undefined` when Git cannot resolve it. */
export function treeOf(commit: string): string | undefined {
  return gitLine(['rev-parse', '--verify', '--quiet', `${commit}^{tree}`]);
}

/** Counts the files whose content differs between `commit` and `HEAD`. */
function countChangedFiles(commit: string): number | undefined {
  try {
    return collectChangedFiles({ rootDir, base: { commit }, head: 'HEAD' }).length;
  } catch {
    return undefined;
  }
}

/**
 * Returns whether the merge base passed. It is complete when it is an ancestor
 * of `defaultBase` or its tree matches a complete ledger entry.
 */
function mergeBaseIsComplete(
  mergeBase: string,
  usable: readonly LedgerEntry[],
  configuredBase: string,
  defaultBase: string,
): boolean {
  if (
    configuredBase === defaultBase ||
    gitSucceeds(['merge-base', '--is-ancestor', mergeBase, defaultBase])
  ) {
    return true;
  }
  const tree = treeOf(mergeBase);
  return usable.some((entry) => entry.complete && entry.tree === tree);
}

/**
 * Returns the {@link MAX_CANDIDATES} newest usable entries, unless an entry
 * already has `headTree`. A recheck of a passing tree uses the configured
 * base's merge base.
 */
export function ledgerCandidates(
  usable: readonly LedgerEntry[],
  headTree: string | undefined,
): Candidate[] {
  if (usable.some((entry) => entry.tree === headTree)) {
    return [];
  }
  return usable
    .slice(0, MAX_CANDIDATES)
    .map(({ commit, complete }) => ({ commit, complete, fromLedger: true }));
}

/**
 * Chooses a comparison for `HEAD` from the merge base of `configuredBase` and
 * `HEAD` or a closer entry from {@link ledgerCandidates}. Returns `undefined`
 * when Git cannot find a merge base and no entry can be compared.
 */
export function chooseRunComparison(
  usable: readonly LedgerEntry[],
  configuredBase: string,
  defaultBase: string,
): Comparison | undefined {
  const mergeBase = gitLine(['merge-base', configuredBase, 'HEAD']);
  const mergeBaseCandidate: Candidate[] =
    mergeBase === undefined
      ? []
      : [
          {
            commit: mergeBase,
            complete: mergeBaseIsComplete(mergeBase, usable, configuredBase, defaultBase),
            fromLedger: false,
          },
        ];
  return chooseComparison(
    [...mergeBaseCandidate, ...ledgerCandidates(usable, treeOf('HEAD'))],
    countChangedFiles,
  );
}

/**
 * Returns the usable ledger commit with a matching tree for each commit in
 * `commits` that has passed.
 */
export function passedCommits(
  commits: readonly string[],
  usable: readonly LedgerEntry[],
): Map<string, string> {
  const byTree = new Map(usable.map((entry) => [entry.tree, entry.commit]));
  return new Map(
    commits.flatMap((commit) => {
      const passedAs = byTree.get(treeOf(commit) ?? '');
      return passedAs === undefined ? [] : [[commit, passedAs] as const];
    }),
  );
}
