// Import from the dedicated entry point, not the `date-fns` barrel, which
// re-exports ~200 functions and bloats this CLI's startup cost.
import { formatDistance } from 'date-fns/formatDistance';
import pc from 'picocolors';
import type { SessionInfo, SessionStatus } from './session_info.ts';
import type { BranchMergeStatus } from './worktree_info.ts';

/** The display-facing facts for one worktree in the interactive cleaner. */
export interface WorktreeView {
  name: string;
  branch: string | null;
  merge: BranchMergeStatus;
  /** Working tree has uncommitted changes. */
  dirty: boolean;
  /** At least one process (dev server / Noemata stack / Playwright) is running. */
  live: boolean;
  session: SessionInfo;
}

/**
 * The worktree's session lifecycle from its metadata alone: no session is
 * `untracked`, otherwise `archived` or `active` per Claude Desktop's flag.
 * Running processes are reported separately (see {@link WorktreeView.live} and
 * the `running` badge), so an archived worktree with a stray server still reads
 * as `archived` — a prime cleanup candidate.
 */
export function sessionStatus(view: WorktreeView): SessionStatus {
  if (view.session.lastUpdated === null) {
    return 'untracked';
  }
  return view.session.archived ? 'archived' : 'active';
}

/** A worktree is safe to clean when it's merged, clean, and has no live process. */
export function isSafe(view: WorktreeView): boolean {
  return view.merge.state === 'merged' && !view.dirty && !view.live;
}

/** Width the leading status word is padded to so the columns align. */
const STATUS_WIDTH = 'untracked'.length;
const TITLE_MAX = 72;

/** Color per session status: active=green, archived=blue, untracked=dim. */
const STATUS_COLOR: Record<SessionStatus, (text: string) => string> = {
  active: pc.green,
  archived: pc.blue,
  untracked: pc.dim,
};

/** Status word padded to align the leading column (the `clean` layout). */
function statusBadge(status: SessionStatus): string {
  return STATUS_COLOR[status](status.padEnd(STATUS_WIDTH));
}

/** Status word, unpadded, for the inline metadata line (kill/remove layouts). */
function statusWord(status: SessionStatus): string {
  return STATUS_COLOR[status](status);
}

export function mergeLabel(merge: BranchMergeStatus): string {
  if (merge.state === 'merged') {
    return 'merged';
  }
  if (merge.state === 'unmerged') {
    return `${merge.ahead} unmerged`;
  }
  return 'merge ?';
}

function mergeBadge(merge: BranchMergeStatus): string {
  const text = mergeLabel(merge);
  if (merge.state === 'merged') {
    return pc.green(text);
  }
  if (merge.state === 'unmerged') {
    return pc.yellow(text);
  }
  return pc.dim(text);
}

/** Human "time since", e.g. "about 3 hours ago" — no "updated" prefix. */
export function relativeTime(date: Date, now: number): string {
  return formatDistance(date, now, { addSuffix: true });
}

/** Clamp a session title to {@link TITLE_MAX}; `null` stays `null`. */
function clampTitle(title: string | null): string | null {
  if (title === null) {
    return null;
  }
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
}

/**
 * The worktree's identity for the secondary line: its branch, plus the worktree
 * directory name only when the branch doesn't already encode it (e.g. branch
 * `claude/cel-lead-lag` in worktree `amazing-kilby-cf1f84` shows both, but
 * `claude/foo` in `foo` shows just the branch).
 */
export function identity(name: string, branch: string | null): string {
  if (branch === null) {
    return name;
  }
  if (branch === name || branch.endsWith(`/${name}`)) {
    return branch;
  }
  return `${branch} (${name})`;
}

/** A row for the `worktree:kill` picker — only worktrees with live processes. */
export interface KillRow {
  name: string;
  branch: string | null;
  title: string | null;
  /** Names of the running processes, e.g. `['server', 'storybook']`. */
  processes: string[];
}

/**
 * Title-led, two-line label for `worktree:kill`. The session title anchors line
 * one; line two carries the branch/worktree identity and the running process
 * names (the accent), since those are what the command stops.
 */
export function killOptionLabel(row: KillRow): string {
  const title = clampTitle(row.title);
  const id = identity(row.name, row.branch);
  const running = `${pc.dim('running:')} ${pc.cyan(row.processes.join(', '))}`;
  const head = title !== null ? pc.bold(title) : id;
  const sub = title !== null ? `${pc.dim(id)}   ${running}` : running;
  return `${head}\n   ${sub}`;
}

/**
 * Title-led, two-line label for `worktree:remove`. Line one is the session
 * title; line two is the branch/worktree identity, session status, and last
 * activity, plus a yellow risk hint (unmerged / dirty / running) explaining why
 * a worktree isn't pre-selected.
 */
export function removeOptionLabel(view: WorktreeView, now: number): string {
  const title = clampTitle(view.session.title);
  const head = title !== null ? pc.bold(title) : identity(view.name, view.branch);

  const segments: string[] = [];
  if (title !== null) {
    segments.push(pc.dim(identity(view.name, view.branch)));
  }
  segments.push(statusWord(sessionStatus(view)));
  if (view.session.lastUpdated !== null) {
    segments.push(pc.dim(relativeTime(view.session.lastUpdated, now)));
  }
  const risk: string[] = [];
  if (view.merge.state === 'unmerged') {
    risk.push(`${view.merge.ahead} unmerged`);
  }
  if (view.dirty) {
    risk.push('dirty');
  }
  if (view.live) {
    risk.push('running');
  }
  if (risk.length > 0) {
    segments.push(pc.yellow(risk.join(', ')));
  }
  return `${head}\n   ${segments.join(pc.dim('  ·  '))}`;
}

/**
 * Two-line checklist label for a worktree:
 *   <status>  <name> [<branch>]
 *      <merge>  <dirty?>  <when>  · <session title>
 * Status and merge are colored; the second line is dimmed. clack only shows an
 * option's `hint` for the focused row, so all of this lives in the label, which
 * renders on every row.
 */
export function worktreeOptionLabel(view: WorktreeView, now: number): string {
  const branch = view.branch === null ? '' : ` ${pc.dim(`[${view.branch}]`)}`;
  const head = `${statusBadge(sessionStatus(view))}  ${view.name}${branch}`;

  const meta = [mergeBadge(view.merge)];
  if (view.dirty) {
    meta.push(pc.red('dirty'));
  }
  if (view.session.lastUpdated !== null) {
    meta.push(pc.dim(relativeTime(view.session.lastUpdated, now)));
  }
  const title = clampTitle(view.session.title);
  if (title !== null) {
    meta.push(pc.dim(`· ${title}`));
  }
  return `${head}\n   ${meta.join('  ')}`;
}
