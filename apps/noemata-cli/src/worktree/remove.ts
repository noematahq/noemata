import * as clack from '@clack/prompts';
import { getWorktreeName, worktreeDatabaseName } from '@noemata/workspace/worktree.ts';
import { DEFAULT_DB_DATABASE } from '@noemata/app-config/config/db/db_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { runCLICommand } from '../run_cli_command.ts';
import { dropWorktreeDatabase, purgeWorktreeData } from './worktree_db.ts';
import { removeOptionLabel } from './worktree_clean_view.ts';
import { gatherWorktreeCandidates, selectCandidates } from './worktree_picker.ts';
import { WorktreeGitError, removeWorktree } from './worktree_info.ts';
import { killWorktreeProcesses } from './worktree_processes.ts';
import { ensureWorktreeProjectDir, withWorktreeConnection } from './worktree_project.ts';

ensureWorktreeProjectDir(process.argv);

interface RemoveContext {
  /** Database the collector exports OTel data into, for the telemetry purge. */
  database: string;
  dryRun: boolean;
  logger: Logger;
}

/**
 * `pnpm worktree:remove` — interactively tear a worktree down: stop its
 * processes, drop its file-store database, then `git worktree remove` it. The
 * branch is kept, so the work stays recoverable. Worktrees that are merged,
 * clean, and idle are pre-selected; risky ones (unmerged / dirty / running) are
 * listed unchecked and only removed (with `--force`) when explicitly selected.
 */
await runCLICommand(
  async ({ args, logger }) =>
    withWorktreeConnection(logger, async (opened) => {
      const connection = opened?.connection ?? null;
      const context: RemoveContext = {
        database: opened?.database ?? DEFAULT_DB_DATABASE,
        dryRun: args.values['dry-run'] === true,
        logger,
      };

      {
        if (!process.stdin.isTTY) {
          logger.warn('worktree:remove is interactive; run it in a terminal.');
          return;
        }
        const candidates = await gatherWorktreeCandidates(getWorktreeName());
        if (candidates.length === 0) {
          clack.log.info('No worktrees to remove.');
          return;
        }

        const selected = await selectCandidates(
          candidates,
          'Select worktrees to remove (kill + drop DB + delete worktree, keep branch):',
          removeOptionLabel,
        );
        if (selected.length === 0) {
          clack.log.info('Nothing selected.');
          return;
        }

        for (const candidate of selected) {
          logger.info(`Removing ${candidate.target.name}…`);
          await killWorktreeProcesses(candidate.procs, context);
          // The collector tags telemetry with the worktree's database name, so
          // purge by `database`, not the raw worktree name.
          const database = worktreeDatabaseName(candidate.target.name);
          if (database !== null) {
            await dropWorktreeDatabase(connection, database, context);
            await purgeWorktreeData(connection, database, context);
          }
          await removeWorktreeDir(candidate.path, context);
        }
      }
    }),
  {
    usage: 'pnpm worktree:remove [--project <path>] [--dry-run]',
    description:
      "Interactively kill a worktree's processes, drop its database, purge its collector telemetry, and remove the worktree (its branch is kept). Merged + clean + idle worktrees are pre-selected; risky ones are force-removed only when explicitly chosen.",
    options: {
      project: {
        type: 'string',
        description: 'Project whose config to load (default: projects/dev-ws).',
      },
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'Report what would be removed without doing it.',
      },
    },
  },
);

/**
 * Remove the worktree directory, isolating failures so one bad removal doesn't
 * abort the rest of the selection. The branch is intentionally left in place.
 */
async function removeWorktreeDir(path: string, context: RemoveContext): Promise<void> {
  if (context.dryRun) {
    context.logger.info(`[dry-run] would remove worktree ${path}`);
    return;
  }
  try {
    await removeWorktree(path);
    context.logger.info(`Removed worktree ${path}`);
  } catch (error) {
    context.logger.warn(
      WorktreeGitError.is(error) ? error.message : `Failed to remove worktree ${path}`,
    );
  }
}
