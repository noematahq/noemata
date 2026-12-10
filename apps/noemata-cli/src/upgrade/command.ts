import * as clack from '@clack/prompts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { formatRequiredVersionBump } from '@noemata/cwd/deployment/schema_version';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { TerminalStatus } from '../terminal/status.ts';
import { reportAlertRetirements } from '../publish/report_alert_retirements.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { reportPublicationChecks } from '../publish/report_publication_checks.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { AdoptionPolicy, confirmAdoption } from '../resource/confirm_adoption.ts';
import { DETECTOR_ROLLUPS_MIGRATION } from './migrations/0006_detector_rollups.ts';
import { resolveUpgradeProject } from './resolve_upgrade_project.ts';
import { upgradeWorkspace } from './upgrade_workspace.ts';
import { reportUpgradeFiles } from './report_upgrade_files.ts';
import { UpgradeError } from './upgrade_errors.ts';

/** Runs the build's workspace and deployment migrations without provisioning infrastructure. */
export async function runUpgrade(): Promise<void> {
  await runCLICommand(
    async ({ args, logger: diagnosticLogger }) => {
      const project = await resolveUpgradeProject({
        cwd: process.cwd(),
        projectDir: args.values.project,
        interactive: false,
      });
      const dryRun = args.values['dry-run'] ?? false;
      const verbose = args.values.verbose || args.values.debug || args.values.trace;
      const logger = verbose ? diagnosticLogger : SILENT_LOGGER;
      const status = new TerminalStatus(!verbose);
      clack.intro(`Upgrade${dryRun ? ' (dry run)' : ''}: ${project.name}`);
      try {
        status.update('Preparing upgrade');
        const result = await withInterruptSignal((signal) =>
          upgradeWorkspace({
            project,
            logger,
            dryRun,
            verbose,
            onStatus: (message) => (message === null ? status.clear() : status.update(message)),
            confirmWorkflowsStopped: args.values['confirm-workflows-stopped'] ?? false,
            // `--yes` and a run without a terminal refuse an adoption without
            // `--adopt-tables`. A dry run asks as the upgrade does.
            adoption: new AdoptionPolicy(
              args.values['adopt-tables'] ?? false,
              !args.values.yes && (process.stdin.isTTY ?? false)
                ? (refusal) => {
                    status.clear();
                    return confirmAdoption(refusal);
                  }
                : null,
            ),
            signal,
            onPlanned: (result, localScripts, review) => {
              status.clear();
              if (verbose) {
                clack.log.info(
                  'Publication includes all reviewed workspace edits. Local files and project configuration remain local.',
                );
              }
              clack.log.success('Validation passed.');
              reportUpgradeFiles(review, { verbose });
              if (verbose) {
                clack.log.info(
                  'After approval: ensure session and coordination storage, upgrade the file-store schema, migrate resource metadata, and apply the planned resource steps. Current storage is left unchanged.',
                );
              }
              if ('planned' in result.publication) {
                const { served, revision } = result.publication.planned;
                for (const id of revision.migrations ?? []) {
                  if (!served.migrations?.includes(id)) {
                    if (verbose) {
                      clack.log.step(`Deployment migration: ${id}`);
                    }
                    if (id === DETECTOR_ROLLUPS_MIGRATION) {
                      clack.log.warn(
                        'Detector workflows whose version increases clear saved checkpoints, cursors, and alert state on their next run. Drain and stop all runners before applying with --confirm-workflows-stopped.',
                      );
                    }
                  }
                }
              }
              for (const id of verbose ? localScripts : []) {
                clack.log.step(`Workspace migration: ${id}`);
              }
              if (review.initializing.length > 0) {
                clack.log.warn(
                  `These detectors are still building their baseline. The upgrade discards that progress, and each detector builds its baseline again on this build before it records anything:\n${review.initializing.join('\n')}`,
                );
              }
              if ('planned' in result.publication && result.publication.planned.bump !== null) {
                clack.log.warn(formatRequiredVersionBump(result.publication.planned.bump));
              }
              reportAlertRetirements(result.workflows, result.deletions, { dryRun: true });
            },
            confirm: async () => {
              if (args.values.yes) {
                return true;
              }
              if (!process.stdin.isTTY) {
                throw new UpgradeError(
                  'Approval is required. Review with --dry-run, then pass --yes to approve the full workspace publication.',
                );
              }
              return answerOrExit(
                await clack.confirm({
                  message:
                    'Apply the reviewed workspace and deployment changes, including DDL, and publish?',
                  initialValue: false,
                }),
              );
            },
            onChecked: async (report, staged) => {
              if (report.issues.length > 0) {
                status.clear();
              }
              await reportPublicationChecks(report, {
                workspace: project.dir,
                staged,
                remedy:
                  'Resolve these files and run `noemata upgrade` again. See https://noemata.sh/docs/workspace/upgrading/#troubleshooting',
              });
            },
          }),
        );
        status.clear();
        clack.outro(
          dryRun
            ? 'Dry run complete. No workspace or deployment changes were applied.'
            : result.applied
              ? 'Workspace published and deployment upgraded to this build.'
              : 'Upgrade declined. No workspace or deployment changes were applied.',
        );
        if (!dryRun && !result.applied) {
          throw new GracefulExitError(130);
        }
      } catch (error) {
        status.clear();
        if (!UpgradeError.is(error)) {
          throw error;
        }
        clack.log.error(error.message);
        throw new GracefulExitError(1);
      } finally {
        status.clear();
      }
    },
    {
      usage:
        'noemata upgrade [--project <path>] [--dry-run] [--verbose] [--yes] [--confirm-workflows-stopped] [--adopt-tables]',
      description:
        'Upgrade workspace files and deployment state as the current user. May raise the required build for all instances.',
      options: {
        verbose: {
          type: 'boolean',
          default: false,
          description: 'Show complete file diffs and resource steps.',
        },
        project: { type: 'string', short: 'p', description: 'Path to the project directory.' },
        yes: {
          type: 'boolean',
          default: false,
          description:
            'Approve the full workspace publication and deployment changes without prompting.',
        },
        'confirm-workflows-stopped': {
          type: 'boolean',
          default: false,
          description:
            'Confirm that all workflow runs have finished and every connected runner will remain stopped until the upgrade completes and compatible builds are deployed. The dry run requires this flag whenever the upgrade requires it.',
        },
        'dry-run': {
          type: 'boolean',
          default: false,
          description:
            'Stage and validate upgrades without changing workspace or deployment state.',
        },
        'adopt-tables': {
          type: 'boolean',
          default: false,
          description:
            'Approve adoption of every existing table without an owner comment that a `managed: true` table entry declares. Without it, terminal runs ask after showing the plan, including dry runs. Runs with --yes or without a terminal refuse unapproved adoptions.',
        },
      },
    },
  );
}
