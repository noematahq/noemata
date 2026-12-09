import * as clack from '@clack/prompts';
import { getWorktreeName } from '@noemata/workspace/worktree.ts';
import { runCLICommandWithAppConfig } from '../run_cli_command.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { loadDesktopSessions, readSessionInfo } from './session_info.ts';
import { killOptionLabel } from './worktree_clean_view.ts';
import { pickableWorktrees } from './worktree_info.ts';
import {
  hasRunningProcesses,
  killWorktreeProcesses,
  processesForWorktree,
  runningProcessNames,
  scanProcesses,
} from './worktree_processes.ts';

/**
 * `pnpm worktree:kill` — interactively stop the running dev processes (Noemata
 * server/supervisor/worker stack, Storybook, Playwright MCP) of a worktree,
 * without touching its database or removing it. Lists only worktrees that
 * currently have processes, anchored by session title and showing which
 * processes would be stopped.
 */
await runCLICommandWithAppConfig(
  async ({ args, logger }) => {
    if (!process.stdin.isTTY) {
      logger.warn('worktree:kill is interactive; run it in a terminal.');
      return;
    }
    const dryRun = args.values['dry-run'] === true;
    const entries = pickableWorktrees(getWorktreeName());

    const [scan, desktop] = await Promise.all([scanProcesses(), loadDesktopSessions()]);
    const rows = (
      await Promise.all(
        entries.map(async (entry) => {
          const target = { name: entry.name, path: entry.path };
          const procs = processesForWorktree(scan, target);
          if (!hasRunningProcesses(procs)) {
            return null;
          }
          const session = await readSessionInfo(entry.path, desktop);
          return {
            target,
            procs,
            label: {
              name: target.name,
              branch: entry.branch,
              title: session.title,
              processes: runningProcessNames(procs, target),
            },
          };
        }),
      )
    ).filter((row): row is NonNullable<typeof row> => row !== null);

    if (rows.length === 0) {
      clack.log.info('No worktrees with running processes.');
      return;
    }

    const selection = answerOrExit(
      await clack.multiselect<number>({
        message: 'Select worktrees to kill processes for:',
        options: rows.map((row, index) => ({ value: index, label: killOptionLabel(row.label) })),
        initialValues: rows.map((_, index) => index),
        required: false,
      }),
    );
    if (selection.length === 0) {
      clack.log.info('Nothing selected.');
      return;
    }

    for (const index of selection) {
      const row = rows[index];
      logger.info(`Killing processes for ${row.target.name}…`);
      await killWorktreeProcesses(row.procs, { dryRun, logger });
    }
  },
  {
    usage: 'pnpm worktree:kill [--dry-run]',
    description:
      "Interactively stop a worktree's running dev processes (Noemata stack, Storybook, Playwright). Lists only worktrees that have processes; leaves the database and the worktree itself untouched.",
    options: {
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'Report what would be killed without doing it.',
      },
    },
  },
);
