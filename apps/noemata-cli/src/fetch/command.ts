import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  applyDraftUpdate,
  planDraftUpdate,
  resolveDraftPaths,
  type DraftUpdatePath,
} from '@noemata/cwd/deployment/draft_update';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { FileStoreAuthError, NoFileStoreError } from '../project/db/project_file_store_errors.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { isMissingEnvError } from '../services/service_start.ts';
import { acceptedSide, type ConflictSide } from '../checkout/accepted_side.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { formatConflicts } from '../checkout/format_conflicts.ts';
import { promptResolutions } from '../checkout/prompt_resolutions.ts';
import {
  reportAcceptedConflicts,
  type AcceptedConflict,
} from '../checkout/report_accepted_conflicts.ts';
import { reportResolutions } from '../checkout/report_resolutions.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';

interface FetchOptions {
  project: Project;
  logger: Logger;
  /**
   * The version to use for every conflict. With `null`, the fetch asks for a
   * version for each conflict when `interactive` is `true`, and fails
   * otherwise.
   */
  accept: ConflictSide | null;
  interactive: boolean;
  dryRun: boolean;
}

/**
 * `noemata fetch` writes the deployment's latest revision to the files of the
 * checkout.
 *
 * A file that still equals the version this checkout last fetched or
 * published is updated to the revision's version, and a file that the
 * revision added is written. A file you changed is left as it is. When the
 * revision also changed that file, the path is a conflict. `--accept-theirs`
 * writes the revision's version, and `--accept-ours` keeps your version for
 * the next publish. Without either flag, the command asks for a version for
 * each conflict in a terminal, and fails otherwise. `--dry-run` follows the
 * same conflict behavior, then reports the chosen versions without writing
 * them. A server whose draft is this directory writes new revisions to its
 * files in the same way, so the command is for a checkout without such a
 * server.
 */
export async function runFetch(): Promise<void> {
  await runCLICommand(
    async ({ args, logger }) => {
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });

      const dryRun = args.values['dry-run'] ?? false;
      clack.intro(`${dryRun ? 'Fetch (dry run)' : 'Fetch'}: ${project.name}`);

      try {
        await fetch({
          project,
          logger,
          accept: acceptedSide({
            ours: args.values['accept-ours'],
            theirs: args.values['accept-theirs'],
          }),
          interactive: process.stdin.isTTY ?? false,
          dryRun,
        });
      } catch (error) {
        if (
          NoFileStoreError.is(error) ||
          FileStoreAuthError.is(error) ||
          ProjectDBUnavailableError.is(error) ||
          DeploymentNotInitializedError.is(error) ||
          FileStoreNotInitializedError.is(error) ||
          CoordinationNotInitializedError.is(error) ||
          isMissingEnvError(error)
        ) {
          clack.log.error(error.message);
          clack.outro('Nothing was fetched.');
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      usage: 'noemata fetch [--project <path>] [--accept-ours | --accept-theirs] [--dry-run]',
      description: "Write the deployment's latest revision to the files of the checkout.",
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        'dry-run': {
          type: 'boolean',
          default: false,
          description: 'Report what would be written, then exit without touching the workspace.',
        },
        'accept-ours': {
          type: 'boolean',
          default: false,
          description:
            'Keep the local version of every path that changed on both sides. The next publish publishes it.',
        },
        'accept-theirs': {
          type: 'boolean',
          default: false,
          description:
            "Take the deployment's version of any path that changed on both sides: overwrite the local copy, or DELETE it where the deployment no longer has the path.",
        },
      },
    },
  );
}

/** Updates the checkout's draft on disk to the latest revision, and reports what it wrote. */
async function fetch(options: FetchOptions): Promise<void> {
  const { project, logger, accept, dryRun } = options;
  assertFetchable(project);

  await withInterruptSignal((signal) =>
    withProjectDB({ project, logger }, (db) =>
      withProjectDeployment({ db, reads: 'publishing', signal }, async (deployment) => {
        const draft = checkoutDraft(project.dir, signal);
        const { history } = deployment;
        let plan = await planDraftUpdate({ draft, history, signal });

        // A dry run asks the same questions and refuses the same conflicts as
        // a fetch, but keeps the answers instead of writing them.
        let decided: AcceptedConflict[] =
          accept === null
            ? []
            : plan.conflicts.map(({ path, kind }) => ({ path, kind, side: accept }));
        if (plan.conflicts.length > 0 && accept === null) {
          const report = formatConflicts(plan.conflicts);
          if (!options.interactive) {
            clack.log.error(report);
            clack.log.info(
              "Resolve them with `noemata resolve`, or re-run with --accept-theirs to take the deployment's versions or --accept-ours to keep yours.",
            );
            clack.outro('Nothing was fetched.');
            throw new GracefulExitError(1);
          }
          clack.log.warn(report);
          const chosen = await promptResolutions({
            conflicts: plan.conflicts,
            draft,
            history,
            signal,
          });
          if (chosen === null) {
            clack.outro('Nothing was fetched.');
            throw new GracefulExitError(1);
          }
          if (dryRun) {
            const sides = new Map(chosen.map(({ path, take }) => [path, take]));
            decided = plan.conflicts.flatMap(({ path, kind }) => {
              const side = sides.get(path);
              return side === undefined ? [] : [{ path, kind, side }];
            });
          } else {
            const { results } = await resolveDraftPaths({ draft, history, paths: chosen, signal });
            reportResolutions(chosen, results);
            plan = await planDraftUpdate({ draft, history, signal });
          }
        }
        if (plan.kept.length > 0) {
          clack.log.info(
            `Leaving ${plan.kept.length} local change(s) untouched — run \`noemata publish\` to send them.`,
          );
          logger.debug(
            () => `fetch: local changes ${plan.kept.map(({ path }) => path).join(', ')}`,
          );
        }

        if (dryRun) {
          reportAcceptedConflicts(decided, { dryRun });
          const theirs = new Set(
            decided.filter(({ side }) => side === 'theirs').map(({ path }) => path),
          );
          const taken = [...plan.take, ...plan.conflicts.filter(({ path }) => theirs.has(path))];
          for (const path of taken) {
            clack.log.step(`${path.revision === null ? 'remove' : 'write '} ${path.path}`);
          }
          const left = plan.conflicts.length - decided.length;
          if (left > 0) {
            clack.log.warn(
              `${left} conflict(s) would be left as they are. Resolve them with \`noemata resolve\`.`,
            );
          }
          clack.outro(
            taken.length === 0
              ? 'Dry run: nothing to fetch.'
              : `Dry run: ${describeTaken(taken)}. The workspace was not touched.`,
          );
          return;
        }

        const report = await applyDraftUpdate({
          plan,
          draft,
          history,
          conflicts: accept ?? 'keep',
          signal,
        });
        if (accept !== null) {
          // The warning below reports skipped paths.
          reportAcceptedConflicts(
            plan.conflicts
              .filter(({ path }) => !report.skipped.includes(path))
              .map(({ path, kind }) => ({ path, kind, side: accept })),
            { dryRun },
          );
        }
        if (report.conflicts.length > 0) {
          clack.log.warn(
            `${report.conflicts.length} conflict(s) were left as they are. Resolve them with \`noemata resolve\`.`,
          );
        }
        if (report.skipped.length > 0) {
          clack.log.warn(
            `${report.skipped.length} file(s) changed during the fetch; their local versions were kept:\n${report.skipped.map((path) => `  ${path}`).join('\n')}`,
          );
        }
        clack.outro(
          report.taken.length === 0
            ? `Already up to date with revision ${report.revision.id}.`
            : `Fetched revision ${report.revision.id}: ${describeTaken(report.taken)}.`,
        );
      }),
    ),
  );
}

/** Returns a one-line summary of how many files an update writes and removes. */
function describeTaken(taken: readonly DraftUpdatePath[]): string {
  const removed = taken.filter((path) => path.revision === null).length;
  const counted: [number, string][] = [
    [taken.length - removed, 'written'],
    [removed, 'removed'],
  ];
  return counted
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(', ');
}

/**
 * Throws `NoFileStoreError` unless the project has a `remote` file store. A
 * `remote` project has its deployment in the file store, and a `local`
 * project has its deployment on disk.
 */
function assertFetchable(project: Project): void {
  if (!project.config.fs) {
    throw new NoFileStoreError('unset');
  }
  if ('local' in project.config.fs) {
    throw new NoFileStoreError('local');
  }
}
