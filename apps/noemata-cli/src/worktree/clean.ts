import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { DBConnection } from '@noemata/client/types.ts';
import {
  WORKTREE_DATABASE_PREFIX,
  getManagedAgentWorktreeRoots,
  getWorktreeName,
  getWorktreeNameForPath,
  listWorktrees,
  listWorktreePaths,
  managedWorktreeForPath,
  worktreeDatabaseName,
} from '@noemata/workspace/worktree.ts';
import { DEFAULT_DB_DATABASE } from '@noemata/app-config/config/db/db_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { runCLICommand } from '../run_cli_command.ts';
import { dropWorktreeDatabase, purgeWorktreeData } from './worktree_db.ts';
import { worktreeOptionLabel } from './worktree_clean_view.ts';
import { resolveNamedWorktreeEntry } from './worktree_info.ts';
import { gatherWorktreeCandidates, selectCandidates } from './worktree_picker.ts';
import { ensureWorktreeProjectDir, withWorktreeConnection } from './worktree_project.ts';
import {
  killWorktreeProcesses,
  processesForWorktree,
  scanProcesses,
  type ProcessScan,
  type WorktreeProcesses,
  type WorktreeTarget,
} from './worktree_processes.ts';

ensureWorktreeProjectDir(process.argv);

/**
 * Removes the artifacts a worktree's dev session leaves behind: its file store
 * database (`noemata_wt_<worktree>`) and any still-running dev processes — the
 * Noemata server/supervisor/worker stack (scoped `noemata compose kill`), port-bound
 * dev servers, and the port-less Storybook and Playwright MCP processes.
 *
 * Modes:
 *   - interactive (default in a TTY): list the live worktrees with their
 *     session, status, branch and unmerged-commit context, and clean the ones
 *     the user selects.
 *   - `--worktree <path>` / `WorktreeRemove` hook (JSON on stdin): clean one
 *     named worktree.
 *   - `--prune`: reconcile against `git worktree list` and clean every worktree
 *     that no longer exists — the backstop for when the hook couldn't reach the
 *     database (or never ran).
 *
 * For interactive process-only or full-removal flows, see the sibling
 * `worktree:kill` and `worktree:remove` commands.
 *
 * Database work goes through the database abstraction (`DBConnection`),
 * so it stays database-agnostic; process work is host-level (`lsof`/`ps`/`kill`).
 */
await runCLICommand(
  async ({ args, logger }) =>
    withWorktreeConnection(logger, async (opened) => {
      const context: CleanContext = {
        connection: opened?.connection ?? null,
        database: opened?.database ?? DEFAULT_DB_DATABASE,
        dryRun: args.values['dry-run'] === true,
        logger,
      };

      {
        if (args.values.prune === true) {
          await pruneWorktrees(context);
          return;
        }

        const targetValue =
          typeof args.values.worktree === 'string' ? args.values.worktree : targetFromHookStdin();

        if (targetValue !== null) {
          const scan = await scanProcesses();
          await cleanWorktree(toTarget(targetValue), context, scan);
          return;
        }

        if (process.stdin.isTTY) {
          await selectAndCleanWorktrees(context);
          return;
        }

        logger.warn(
          'No worktree given. Pass --worktree <path>, run with --prune, run interactively in a terminal, or invoke as a WorktreeRemove hook.',
        );
      }
    }),
  {
    usage: 'pnpm worktree:clean [--prune] [--worktree <path>] [--project <path>] [--dry-run]',
    description:
      "Drop a worktree's file store database, purge its collector telemetry, and kill its dev processes. Run interactively in a terminal to pick worktrees; with --prune, clean every worktree that no longer exists.",
    options: {
      prune: {
        type: 'boolean',
        default: false,
        description:
          'Clean every worktree that no longer exists, reconciled against `git worktree list`.',
      },
      worktree: {
        type: 'string',
        description: 'Path (or name) of a single worktree to clean.',
      },
      project: {
        type: 'string',
        description: 'Project whose config to load (default: projects/dev-ws).',
      },
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'Report what would be dropped/killed without doing it.',
      },
    },
  },
);

interface CleanContext {
  /** `null` when no database is configured — process cleanup still runs. */
  connection: DBConnection | null;
  /** Database the collector exports OTel data into, for the telemetry purge. */
  database: string;
  dryRun: boolean;
  logger: Logger;
}

function toTarget(value: string): WorktreeTarget {
  if (value.includes('/')) {
    const path = value.replace(/\/+$/, '');
    return { name: getWorktreeNameForPath(path) ?? basename(path), path };
  }
  const entry = resolveNamedWorktreeEntry(value, listWorktrees(), getWorktreeNameForPath);
  return entry === null ? { name: value, path: null } : { name: entry.name, path: entry.path };
}

/** Reads a `WorktreeRemove` hook payload from stdin and extracts the worktree path. */
function targetFromHookStdin(): string | null {
  if (process.stdin.isTTY) {
    return null;
  }
  let raw: string;
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    return null;
  }
  if (raw.length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  for (const key of ['worktree_path', 'worktreePath', 'path', 'worktree', 'cwd']) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return null;
}

/** Existing databases that follow the worktree naming scheme. */
async function listWorktreeDatabases(context: CleanContext): Promise<string[]> {
  if (context.connection === null) {
    return [];
  }
  const names = await context.connection.listDatabases(null);
  return names.filter((name) => name.startsWith(`${WORKTREE_DATABASE_PREFIX}_`));
}

/** Drop a worktree's database and kill its already-bucketed processes. */
async function cleanTarget(
  target: WorktreeTarget,
  procs: WorktreeProcesses,
  context: CleanContext,
): Promise<void> {
  // The collector tags telemetry with the worktree's database name (see
  // getCollectorInstanceId), so purge by `database`, not the raw worktree name.
  const database = worktreeDatabaseName(target.name);
  if (database !== null) {
    await dropWorktreeDatabase(context.connection, database, context);
    await purgeWorktreeData(context.connection, database, context);
  }
  await killWorktreeProcesses(procs, context);
}

async function cleanWorktree(
  target: WorktreeTarget,
  context: CleanContext,
  scan: ProcessScan,
): Promise<void> {
  await cleanTarget(target, processesForWorktree(scan, target), context);
}

/**
 * Interactive flow: list every linked worktree, excluding the main tree, the
 * current worktree, and locked worktrees —
 * annotated with session, status, branch and unmerged-commit context, and clean
 * the ones the user selects. Safe worktrees (merged, clean, no live process) are
 * pre-selected.
 */
async function selectAndCleanWorktrees(context: CleanContext): Promise<void> {
  const candidates = await gatherWorktreeCandidates(getWorktreeName());
  if (candidates.length === 0) {
    context.logger.info('No worktrees to clean.');
    return;
  }

  const selected = await selectCandidates(
    candidates,
    'Select worktrees to clean (drop DB + kill processes):',
    worktreeOptionLabel,
  );
  if (selected.length === 0) {
    context.logger.info('Nothing selected.');
    return;
  }

  for (const candidate of selected) {
    context.logger.info(`Cleaning ${candidate.target.name}…`);
    await cleanTarget(candidate.target, candidate.procs, context);
  }
}

async function pruneWorktrees(context: CleanContext): Promise<void> {
  const livePaths = new Set(listWorktreePaths());
  const liveDatabases = new Set(
    [...livePaths]
      .map((path) => getWorktreeNameForPath(path))
      .filter((name): name is string => name !== null)
      .map(worktreeDatabaseName)
      .filter((db): db is string => db !== null),
  );

  const orphanDatabases = (await listWorktreeDatabases(context)).filter(
    (db) => !liveDatabases.has(db),
  );
  for (const database of orphanDatabases) {
    await dropWorktreeDatabase(context.connection, database, context);
    // The instance tag equals the worktree database name, so the orphan db name
    // is exactly the tag to purge — no lossy un-sanitizing of the worktree name.
    await purgeWorktreeData(context.connection, database, context);
  }
  if (context.connection !== null && orphanDatabases.length === 0) {
    context.logger.info('No orphaned worktree databases.');
  }

  // A process is orphaned when it belongs to a worktree directory that's no
  // longer live. Listeners are matched by their worktree port band; the Noemata
  // stack and the port-less Storybook/Playwright processes by a cwd/project dir
  // under a non-live worktree segment. Requiring a worktree association avoids
  // killing the active session or unrelated apps.
  const roots = getManagedAgentWorktreeRoots();
  const isOrphanPath = (path: string | null | undefined): boolean => {
    if (path === null || path === undefined) {
      return false;
    }
    const worktreePath = managedWorktreeForPath(path, roots);
    return worktreePath !== null && !livePaths.has(worktreePath);
  };

  const scan = await scanProcesses();
  const orphans: WorktreeProcesses = {
    listeners: scan.listeners.filter((listener) => isOrphanPath(listener.cwd)),
    noemata: scan.noemata.filter((proc) => isOrphanPath(proc.cwd)),
    commands: scan.commands.filter((proc) => isOrphanPath(proc.cwd)),
  };
  const handled = await killWorktreeProcesses(orphans, context);
  if (handled.size === 0) {
    context.logger.info('No orphaned worktree processes.');
  }
}
