import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Width of the per-worktree port band. A worktree's offset is in `[1, RANGE]`,
 * so derived ports stay close to their base (e.g. the server's 3000 maps to
 * 3001–3064). Distinct base ports that are more than `RANGE` apart therefore
 * never overlap across worktrees.
 */
export const WORKTREE_PORT_RANGE = 64;

/**
 * Runs a read-only git command, returning trimmed stdout, or `null` when git
 * fails. The ambient git environment (`GIT_DIR`, `GIT_WORK_TREE`, …) is
 * removed, because a git hook such as `pre-push` exports `GIT_DIR`, which takes
 * precedence over the process's directory and over `-C`.
 */
function git(args: string[]): string | null {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Arguments for `git rev-parse` to print the absolute git and common dirs on
 * separate lines.
 */
const GIT_DIRS_ARGS = ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'];

/**
 * The name of the current linked git worktree, or `null` when running in the
 * main working tree (or outside a git repository).
 *
 * Detection compares the worktree's private git dir against the shared common
 * dir: they're equal in the main tree and differ in a linked worktree. The name
 * is Git's private worktree-directory basename, which is unique within the
 * repository and stable for the worktree's lifetime.
 */
export function getWorktreeName(): string | null {
  return worktreeNameFromRevParse(git(GIT_DIRS_ARGS));
}

/**
 * The stable, repository-unique name Git assigned to a linked worktree.
 *
 * A checkout directory's basename is not unique for agents that use a layout
 * such as `<root>/<task-id>/<repo-name>`. Git's private directory under
 * `<common-dir>/worktrees/` is unique for every linked checkout and remains
 * stable until that worktree is removed.
 */
export function worktreeNameFromGitDirs(
  gitDir: string | null,
  commonDir: string | null,
): string | null {
  if (gitDir === null || commonDir === null || gitDir === commonDir) {
    return null;
  }
  return basename(gitDir);
}

/** The Git-assigned name of a linked worktree at `path`, or `null` for the main tree. */
export function getWorktreeNameForPath(path: string): string | null {
  return worktreeNameFromRevParse(git(['-C', path, ...GIT_DIRS_ARGS]));
}

/**
 * Returns the worktree name from the output of {@link GIT_DIRS_ARGS}, with
 * `\n` or `\r\n` line endings, or `null` when git failed.
 */
export function worktreeNameFromRevParse(output: string | null): string | null {
  const [gitDir = null, commonDir = null] = output?.split(/\r?\n/) ?? [];
  return worktreeNameFromGitDirs(gitDir, commonDir);
}

/**
 * FNV-1a, kept inline so the offset is deterministic without a dependency.
 */
function hash(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Base ports the per-worktree offset is added to.
 *
 * The server sits at 3210 ("3-2-1-0") rather than the obvious 3000, which is the
 * single most contended port on a developer machine — Node/Next/Rails/Vite
 * scaffolds and Grafana all default to it. That collision is not merely
 * inconvenient here: production resolves `'auto'` to this base port, and a
 * readiness probe against a port some other process already holds reports a
 * healthy Noemata that is not running. The whole
 * `[3210, 3210 + WORKTREE_PORT_RANGE]` window matters, since worktrees offset
 * into it — it clears Grafana (3000), Loki (3100), Tempo (3200), MySQL (3306)
 * and RDP (3389).
 */
export const SERVER_BASE_PORT = 3210;
export const STORYBOOK_BASE_PORT = 6006;
export const WEBSITE_BASE_PORT = 4321;

/**
 * Deterministic port offset in `[1, WORKTREE_PORT_RANGE]` for a worktree name.
 * The mapping is stable but, being a hash, two worktrees can occasionally land
 * on the same offset.
 */
function worktreePortOffset(name: string): number {
  return (hash(name) % WORKTREE_PORT_RANGE) + 1;
}

/** Env var that pins the worktree port offset, bypassing the name hash. */
export const WORKTREE_OFFSET_ENV = 'NOEMATA_WORKTREE_OFFSET';

/**
 * The port offset for a worktree name, or `0` for null. Adding it to a
 * service's base port keeps parallel worktree dev servers from colliding.
 *
 * {@link WORKTREE_OFFSET_ENV} overrides the derived value with an explicit
 * integer in `[0, WORKTREE_PORT_RANGE]` — the escape hatch for the rare case
 * of two worktrees hashing to the same offset, and the seam tests use to make
 * `'auto'` port resolution deterministic regardless of where they run.
 */
export function getWorktreePortOffset(name: string | null): number {
  const override = process.env[WORKTREE_OFFSET_ENV];
  if (override !== undefined && override !== '') {
    const parsed = Number(override);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > WORKTREE_PORT_RANGE) {
      throw new Error(
        `${WORKTREE_OFFSET_ENV} must be an integer in [0, ${WORKTREE_PORT_RANGE}], got "${override}".`,
      );
    }
    return parsed;
  }
  return name === null ? 0 : worktreePortOffset(name);
}

/** The dev-server ports for a given worktree name, keyed by service. */
export interface WorktreePorts {
  server: number;
  storybook: number;
  website: number;
}

export function worktreePorts(name: string): WorktreePorts {
  const offset = worktreePortOffset(name);
  return {
    server: SERVER_BASE_PORT + offset,
    storybook: STORYBOOK_BASE_PORT + offset,
    website: WEBSITE_BASE_PORT + offset,
  };
}

/**
 * Resolve a configured local-service port to the literal port to bind.
 *
 * A numeric port is honoured verbatim. `'default'` uses the standard base
 * port. `'auto'` — and an unset port, which defaults to `'auto'` — resolves
 * to `basePort` plus `portOffset`, the {@link getWorktreePortOffset} of the
 * checkout, so parallel worktrees bind distinct ports for the same service
 * without explicit configuration. Outside a worktree the offset is `0`, so
 * `'auto'` is just `basePort`.
 *
 * Only meaningful for ports the process itself binds (the noemata-app server,
 * a locally-managed ClickHouse / collector). Ports of `external` services are
 * the remote's and must never be offset.
 */
export function resolveServicePort(
  port: number | 'default' | 'auto' | 'worktree' | undefined,
  basePort: number,
  portOffset: number,
): number {
  return typeof port === 'number' ? port : port === 'default' ? basePort : basePort + portOffset;
}

/**
 * Resolve the noemata-app server's configured port. See {@link resolveServicePort}.
 *
 * The noemata-app server and the CLI both use it. The server resolves
 * `'auto'` at runtime for a standalone `pnpm dev`. The CLI resolves it once
 * when it regenerates a project's `server.yml`, so the bound port, the
 * readiness probe, and the port-conflict check all use the same number.
 */
export function resolveServerPort(
  port: number | 'default' | 'auto' | 'worktree' | undefined,
  portOffset: number,
): number {
  return resolveServicePort(port, SERVER_BASE_PORT, portOffset);
}

/**
 * Every port a worktree dev server could occupy (every service, all offsets).
 * Used by `worktree:clean --prune` to find dev servers whose worktree is gone.
 */
export function allWorktreePorts(): number[] {
  const ports: number[] = [];
  for (let offset = 1; offset <= WORKTREE_PORT_RANGE; offset++) {
    ports.push(SERVER_BASE_PORT + offset, STORYBOOK_BASE_PORT + offset, WEBSITE_BASE_PORT + offset);
  }
  return ports;
}

/**
 * Prefix for per-worktree file store databases. Deliberately distinctive so the
 * `worktree:clean --prune` sweep can identify worktree-owned databases without
 * risking a user's own `database` (e.g. `noemata_staging`).
 */
export const WORKTREE_DATABASE_PREFIX = 'noemata_wt';

/**
 * The ClickHouse database name for a given worktree, e.g.
 * `noemata_wt_my_worktree`. The name is sanitized to the `[A-Za-z0-9_]`
 * identifier charset ClickHouse requires (worktree names typically contain
 * hyphens). Returns `null` for the main tree (`null`) and for a name that
 * sanitizes to empty.
 */
export function worktreeDatabaseName(worktreeName: string | null): string | null {
  if (worktreeName === null) {
    return null;
  }
  const suffix = worktreeName.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return suffix.length === 0 ? null : `${WORKTREE_DATABASE_PREFIX}_${suffix}`;
}

/**
 * Absolute paths of every git worktree (main tree included), as reported by
 * `git worktree list`. Empty when outside a git repository.
 */
export function listWorktreePaths(): string[] {
  const output = git(['worktree', 'list', '--porcelain']);
  if (output === null) {
    return [];
  }
  return output
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).trim());
}

/** A worktree from `git worktree list --porcelain`, with branch and lock state. */
export interface WorktreeEntry {
  /** Absolute path of the worktree's root. */
  path: string;
  /** Short branch name (no `refs/heads/` prefix), or `null` when detached. */
  branch: string | null;
  /** Whether the worktree is locked (e.g. an active agent worktree). */
  locked: boolean;
  /** Whether this is the repository's bare main entry. */
  bare: boolean;
}

/**
 * Pure parse of `git worktree list --porcelain` into {@link WorktreeEntry}s.
 * The porcelain output is blank-line-separated blocks, each led by a
 * `worktree <path>` line and optionally carrying `branch`, `detached`, `bare`,
 * and `locked` attribute lines. Exposed for testing.
 */
export function parseWorktreeList(output: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = {
        path: line.slice('worktree '.length).trim(),
        branch: null,
        locked: false,
        bare: false,
      };
      entries.push(current);
    } else if (current === null) {
      continue;
    } else if (line.startsWith('branch ')) {
      current.branch = line
        .slice('branch '.length)
        .trim()
        .replace(/^refs\/heads\//, '');
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line === 'locked' || line.startsWith('locked ')) {
      current.locked = true;
    }
  }
  return entries;
}

/**
 * Every git worktree (main tree included) with its branch and lock state.
 * Empty when outside a git repository. See {@link listWorktreePaths} for the
 * path-only form used by `--prune`.
 */
export function listWorktrees(): WorktreeEntry[] {
  const output = git(['worktree', 'list', '--porcelain']);
  return output === null ? [] : parseWorktreeList(output);
}

/**
 * Absolute path of the main working tree's root (the parent of the shared
 * `.git` common dir), resolvable from any linked worktree. `null` outside a git
 * repository.
 */
export function getMainRepoRoot(): string | null {
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return commonDir === null ? null : dirname(commonDir);
}

/** Repository override for a non-default Codex worktree root. */
const CODEX_WORKTREE_ROOT_ENV = 'NOEMATA_CODEX_WORKTREE_ROOT';

/** A directory that an agent host reserves for linked worktrees. */
export interface ManagedAgentWorktreeRoot {
  path: string;
  /** Number of path segments from this root to a worktree checkout. */
  worktreeDepth: number;
}

/**
 * Worktree roots managed by Claude Code and Codex on this host.
 *
 * Claude Code stores a checkout directly below the repository-local root.
 * Codex defaults to `$CODEX_HOME/worktrees/<task-id>/<repo-name>`; set
 * {@link CODEX_WORKTREE_ROOT_ENV} when Codex is configured with another root.
 */
export function getManagedAgentWorktreeRoots(): ManagedAgentWorktreeRoot[] {
  const mainRoot = getMainRepoRoot();
  const codexRoot =
    process.env[CODEX_WORKTREE_ROOT_ENV] ??
    join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'worktrees');
  return [
    ...(mainRoot === null
      ? []
      : [{ path: resolve(mainRoot, '.claude', 'worktrees'), worktreeDepth: 1 }]),
    { path: resolve(codexRoot), worktreeDepth: 2 },
  ];
}

/**
 * The managed worktree checkout containing `path`, or `null` when the path is
 * outside an agent-managed root or does not reach a checkout boundary.
 */
export function managedWorktreeForPath(
  path: string,
  roots: ManagedAgentWorktreeRoot[],
): string | null {
  const absolutePath = resolve(path);
  for (const root of roots) {
    const absoluteRoot = resolve(root.path);
    const fromRoot = relative(absoluteRoot, absolutePath);
    if (
      fromRoot === '' ||
      fromRoot === '..' ||
      fromRoot.startsWith(`..${sep}`) ||
      isAbsolute(fromRoot)
    ) {
      continue;
    }
    const segments = fromRoot.split(sep);
    if (segments.length >= root.worktreeDepth) {
      return join(absoluteRoot, ...segments.slice(0, root.worktreeDepth));
    }
  }
  return null;
}
