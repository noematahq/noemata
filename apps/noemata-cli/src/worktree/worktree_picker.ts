import * as clack from '@clack/prompts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { loadDesktopSessions, readSessionInfo } from './session_info.ts';
import { isSafe, type WorktreeView } from './worktree_clean_view.ts';
import {
  branchMergeStatus,
  isDirty,
  pickableWorktrees,
  type BranchMergeStatus,
} from './worktree_info.ts';
import {
  hasRunningProcesses,
  processesForWorktree,
  scanProcesses,
  type WorktreeProcesses,
  type WorktreeTarget,
} from './worktree_processes.ts';

/** Reference the unmerged check compares each worktree branch against. */
const MAIN_REF = 'main';

/** A selectable worktree: its clean target, processes, and display view. */
export interface WorktreeCandidate {
  target: WorktreeTarget;
  /** Absolute worktree directory (always known for a picked worktree). */
  path: string;
  procs: WorktreeProcesses;
  view: WorktreeView;
}

/**
 * Gather every selectable worktree with the metadata the pickers display:
 * branch merge state, working-tree dirtiness, session, and running processes.
 * Sorted safe-first (merged + clean + idle), then most-recently-active, so the
 * cursor starts on a pre-checked row. Shared by `worktree:clean` and
 * `worktree:remove`; `worktree:kill` gathers a lighter, process-only list.
 */
export async function gatherWorktreeCandidates(
  currentName: string | null,
): Promise<WorktreeCandidate[]> {
  const entries = pickableWorktrees(currentName);
  if (entries.length === 0) {
    return [];
  }
  const [scan, desktop] = await Promise.all([scanProcesses(), loadDesktopSessions()]);
  const candidates = await Promise.all(
    entries.map(async (entry) => {
      const target: WorktreeTarget = { name: entry.name, path: entry.path };
      const [merge, dirty, session] = await Promise.all([
        entry.branch === null
          ? Promise.resolve<BranchMergeStatus>({ state: 'unknown', ahead: 0 })
          : branchMergeStatus(MAIN_REF, entry.branch),
        isDirty(entry.path),
        readSessionInfo(entry.path, desktop),
      ]);
      const procs = processesForWorktree(scan, target);
      const view: WorktreeView = {
        name: target.name,
        branch: entry.branch,
        merge,
        dirty,
        live: hasRunningProcesses(procs),
        session,
      };
      return { target, path: entry.path, procs, view };
    }),
  );
  return candidates.sort((a, b) => {
    if (isSafe(a.view) !== isSafe(b.view)) {
      return isSafe(a.view) ? -1 : 1;
    }
    return (
      (b.view.session.lastUpdated?.getTime() ?? 0) - (a.view.session.lastUpdated?.getTime() ?? 0)
    );
  });
}

/**
 * Present the candidates as a multi-select checklist (safe worktrees
 * pre-checked) and return the ones the user picked. Each command supplies its
 * own row `label` and `message`.
 */
export async function selectCandidates(
  candidates: WorktreeCandidate[],
  message: string,
  label: (view: WorktreeView, now: number) => string,
): Promise<WorktreeCandidate[]> {
  const now = Date.now();
  const selection = answerOrExit(
    await clack.multiselect<number>({
      message,
      options: candidates.map((candidate, index) => ({
        value: index,
        label: label(candidate.view, now),
      })),
      initialValues: candidates.flatMap((candidate, index) =>
        isSafe(candidate.view) ? [index] : [],
      ),
      required: false,
    }),
  );
  return selection.map((index) => candidates[index]);
}
