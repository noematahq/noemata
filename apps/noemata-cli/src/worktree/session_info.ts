import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';

/** Lifecycle of the Claude session(s) backing a worktree. */
export type SessionStatus = 'active' | 'archived' | 'untracked';

/** Claude session facts surfaced for a worktree in the cleanup picker. */
export interface SessionInfo {
  /** AI-generated / session title, the last user prompt as a fallback, or `null`. */
  title: string | null;
  /** When the most recent matching session was last active, or `null` if none. */
  lastUpdated: Date | null;
  /** Whether that most recent session is archived (a Claude Desktop flag). */
  archived: boolean;
}

/** How far a title is truncated for display. */
const FALLBACK_TITLE_MAX = 80;

/**
 * The Claude Code / VS Code transcript directory for a worktree. Both the CLI
 * and the VS Code extension derive the directory name by replacing every `/`
 * and `.` in the absolute project path with `-` (e.g.
 * `/Users/x/dev/repo/.claude/worktrees/foo` →
 * `-Users-x-dev-repo--claude-worktrees-foo`).
 */
export function sessionDirFor(worktreePath: string): string {
  return join(homedir(), '.claude', 'projects', worktreePath.replace(/[/.]/g, '-'));
}

/** Root of the Claude Desktop per-session metadata store. */
function desktopSessionsDir(): string {
  return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
}

/**
 * Extract a display title from a CLI transcript: the last `ai-title` entry, or
 * the last `last-prompt` entry (collapsed + truncated) as a fallback. Returns
 * `null` when neither is present. Exposed for testing.
 */
export function parseSessionTitle(content: string): string | null {
  let title: string | null = null;
  let fallback: string | null = null;
  for (const line of content.split('\n')) {
    // Cheap pre-filter so we only JSON.parse the handful of relevant entries
    // in a transcript that can run to many megabytes.
    if (!line.includes('ai-title') && !line.includes('last-prompt')) {
      continue;
    }
    let entry: { type?: string; aiTitle?: string; lastPrompt?: string };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') {
      title = entry.aiTitle;
    } else if (entry.type === 'last-prompt' && typeof entry.lastPrompt === 'string') {
      fallback = entry.lastPrompt;
    }
  }
  return title ?? truncateTitle(fallback);
}

/** Collapse whitespace and clamp a title to {@link FALLBACK_TITLE_MAX}. */
function truncateTitle(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  return collapsed.length > FALLBACK_TITLE_MAX
    ? `${collapsed.slice(0, FALLBACK_TITLE_MAX - 1)}…`
    : collapsed;
}

/** The most-recently-modified `*.jsonl` transcript in `dir`, or `null`. */
async function newestTranscript(dir: string): Promise<{ path: string; mtime: Date } | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  const transcripts = await Promise.all(
    names
      .filter((name) => name.endsWith('.jsonl'))
      .map(async (name) => {
        const path = join(dir, name);
        try {
          return { path, mtime: (await stat(path)).mtime };
        } catch {
          return null;
        }
      }),
  );
  let newest: { path: string; mtime: Date } | null = null;
  for (const transcript of transcripts) {
    if (transcript !== null && (newest === null || transcript.mtime > newest.mtime)) {
      newest = transcript;
    }
  }
  return newest;
}

/** Title + last-activity from the CLI/VS Code transcript store, or `null`. */
async function readCliSession(
  worktreePath: string,
): Promise<{ title: string | null; lastUpdated: Date } | null> {
  const transcript = await newestTranscript(sessionDirFor(worktreePath));
  if (transcript === null) {
    return null;
  }
  try {
    return {
      title: parseSessionTitle(await readFile(transcript.path, 'utf8')),
      lastUpdated: transcript.mtime,
    };
  } catch {
    return { title: null, lastUpdated: transcript.mtime };
  }
}

/** One Claude Desktop session, indexed by its working directory. */
export interface DesktopSession {
  title: string | null;
  lastActivityAt: Date;
  archived: boolean;
}

/**
 * Parse a Claude Desktop `local_*.json` session file into a `(cwd, session)`
 * pair, or `null` when it lacks the fields we key on. Exposed for testing.
 */
export function parseDesktopSession(raw: string): { cwd: string; session: DesktopSession } | null {
  let parsed: { cwd?: unknown; title?: unknown; lastActivityAt?: unknown; isArchived?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed.cwd !== 'string' || typeof parsed.lastActivityAt !== 'number') {
    return null;
  }
  return {
    cwd: parsed.cwd,
    session: {
      title: typeof parsed.title === 'string' ? truncateTitle(parsed.title) : null,
      lastActivityAt: new Date(parsed.lastActivityAt),
      archived: parsed.isArchived === true,
    },
  };
}

/**
 * Index the Claude Desktop session store by working directory, keeping the
 * most recently active session per directory. Scanned once and shared across
 * worktrees. Empty when the store is absent (Desktop never used).
 */
export async function loadDesktopSessions(): Promise<Map<string, DesktopSession>> {
  const root = desktopSessionsDir();
  let entries: string[];
  try {
    entries = await readdir(root, { recursive: true });
  } catch {
    return new Map();
  }
  const files = entries.filter((entry) => {
    const name = entry.split(sep).pop() ?? '';
    return name.startsWith('local_') && name.endsWith('.json');
  });
  const parsed = await Promise.all(
    files.map(async (rel) => {
      try {
        return parseDesktopSession(await readFile(join(root, rel), 'utf8'));
      } catch {
        return null;
      }
    }),
  );
  const byCwd = new Map<string, DesktopSession>();
  for (const item of parsed) {
    if (item === null) {
      continue;
    }
    const existing = byCwd.get(item.cwd);
    if (existing === undefined || item.session.lastActivityAt > existing.lastActivityAt) {
      byCwd.set(item.cwd, item.session);
    }
  }
  return byCwd;
}

/**
 * Combine the CLI/VS Code transcript and the Claude Desktop session for a
 * worktree into one view. Timestamp and title come from whichever store is most
 * recently active (the CLI transcript's mtime is often a few minutes newer than
 * the Desktop activity stamp from a final write). Archived state, however, is
 * Claude Desktop's explicit "done with this" flag — authoritative regardless of
 * that small recency gap. A worktree with neither store is `untracked`. Pure;
 * exposed for testing.
 */
export function resolveSessionInfo(
  cli: { title: string | null; lastUpdated: Date } | null,
  desktop: DesktopSession | null,
): SessionInfo {
  if (cli === null && desktop === null) {
    return { title: null, lastUpdated: null, archived: false };
  }
  // Order the two sources newest-first; take the first non-null title, the
  // newest timestamp, and Desktop's authoritative archived flag.
  const cliEntry = cli && { title: cli.title, lastUpdated: cli.lastUpdated };
  const desktopEntry = desktop && { title: desktop.title, lastUpdated: desktop.lastActivityAt };
  const ordered = [cliEntry, desktopEntry]
    .filter((entry): entry is { title: string | null; lastUpdated: Date } => entry !== null)
    .sort((a, b) => b.lastUpdated.getTime() - a.lastUpdated.getTime());
  return {
    title: ordered.find((entry) => entry.title !== null)?.title ?? null,
    lastUpdated: ordered[0].lastUpdated,
    archived: desktop?.archived ?? false,
  };
}

/**
 * Read the Claude session title, last-activity time, and archived state for a
 * worktree, combining the CLI/VS Code transcript store with the pre-loaded
 * Claude Desktop index (see {@link loadDesktopSessions}).
 */
export async function readSessionInfo(
  worktreePath: string,
  desktop: Map<string, DesktopSession>,
): Promise<SessionInfo> {
  const cli = await readCliSession(worktreePath);
  return resolveSessionInfo(cli, desktop.get(worktreePath) ?? null);
}
