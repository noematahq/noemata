import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { runCLICommand } from '../run_cli_command.ts';
import { resolveUpgradeProject } from '../upgrade/resolve_upgrade_project.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { readScratchUpgradeStatus } from './scratch_upgrade_status.ts';

/**
 * Prints the {@link readScratchUpgradeStatus} of a project as one JSON line on
 * stdout. `pnpm dev-ws` runs it before it starts `projects/dev-ws`.
 */
await runCLICommand(
  async ({ args }) => {
    const project = await resolveUpgradeProject({
      cwd: process.cwd(),
      projectDir: args.values.project,
      interactive: false,
    });
    const status = await withInterruptSignal((signal) =>
      readScratchUpgradeStatus(project, SILENT_LOGGER, signal),
    );
    process.stdout.write(`${JSON.stringify(status)}\n`);
  },
  {
    usage: 'node apps/noemata-cli/src/worktree/print_scratch_upgrade_status.ts --project <path>',
    description:
      "Print whether `pnpm dev-ws` upgrades the checkout's scratch deployment before it starts the stack.",
    options: {
      project: { type: 'string', short: 'p', description: 'Path to the project directory.' },
    },
  },
);
