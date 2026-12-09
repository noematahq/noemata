import * as clack from '@clack/prompts';
import {
  planDraftUpdate,
  resolveDraftPaths,
  type DraftPathResolution,
  type DraftUpdatePath,
} from '@noemata/cwd/deployment/draft_update';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import { assertSupportedPathPattern, PathPatternError } from '@noemata/cwd/file_system';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { acceptedSide, type ConflictSide } from '../checkout/accepted_side.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { formatConflicts } from '../checkout/format_conflicts.ts';
import { promptResolutions } from '../checkout/prompt_resolutions.ts';
import { reportResolutions } from '../checkout/report_resolutions.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { FileStoreAuthError, NoFileStoreError } from '../project/db/project_file_store_errors.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { isMissingEnvError } from '../services/service_start.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { resolveOutcome } from './resolve_outcome.ts';
import { selectPaths } from './select_paths.ts';

interface ResolveOptions {
  project: Project;
  logger: Logger;
  /** The exact paths or glob patterns to resolve. When it is empty, every conflict is resolved. */
  patterns: readonly string[];
  /**
   * `discard` writes the deployment's version to every selected path, whether
   * or not it is a conflict. `side` selects the version for the selected
   * conflicts, and `null` asks for each conflict in a terminal.
   */
  action: { discard: {} } | { side: ConflictSide | null };
  interactive: boolean;
}

/**
 * `noemata resolve` chooses, for each path, between the checkout's version
 * and the deployment's version.
 *
 * A conflict is a path that this checkout and the deployment both changed
 * since the checkout last fetched or published it. Without path arguments,
 * the command resolves every conflict. With path arguments, it resolves the
 * conflicts they match, and an argument can be a glob pattern. `--ours` keeps
 * the local version, and the next publish publishes it over the deployment's
 * version. `--theirs` writes the deployment's version. In a terminal without
 * either flag, the command asks for each path. `--discard` writes the
 * deployment's version of each selected path, whether or not it is a
 * conflict, which discards the local change.
 */
export async function runResolve(): Promise<void> {
  await runCLICommand(
    async ({ args, logger }) => {
      const interactive = process.stdin.isTTY ?? false;
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive,
        projectDir: args.values.project,
      });
      clack.intro(`Resolve: ${project.name}`);
      try {
        const side = acceptedSide({ ours: args.values.ours, theirs: args.values.theirs });
        const patterns = args.positionals;
        // Throws `PathPatternError` for a pattern the file store cannot match,
        // before the command connects to the database.
        patterns.forEach((pattern) => assertSupportedPathPattern(pattern));
        if (args.values.discard === true && (side !== null || patterns.length === 0)) {
          clack.log.error(
            '--discard needs the paths to discard, and cannot be combined with --ours or --theirs.',
          );
          throw new GracefulExitError(1);
        }
        await resolve({
          project,
          logger,
          patterns,
          action: args.values.discard === true ? { discard: {} } : { side },
          interactive,
        });
      } catch (error) {
        if (
          NoFileStoreError.is(error) ||
          FileStoreAuthError.is(error) ||
          ProjectDBUnavailableError.is(error) ||
          DeploymentNotInitializedError.is(error) ||
          FileStoreNotInitializedError.is(error) ||
          CoordinationNotInitializedError.is(error) ||
          PathPatternError.is(error) ||
          isMissingEnvError(error)
        ) {
          clack.log.error(error.message);
          clack.outro('Nothing was resolved.');
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      usage:
        'noemata resolve [<path or glob>...] [--ours | --theirs] [--project <path>]\n       noemata resolve --discard <path or glob>... [--project <path>]',
      description: "Keep the checkout's version of a path, or take the deployment's.",
      allowPositionals: true,
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        ours: {
          type: 'boolean',
          default: false,
          description: "Keep the checkout's version. The next publish publishes it.",
        },
        theirs: {
          type: 'boolean',
          default: false,
          description:
            "Take the deployment's version: overwrite the local copy, or DELETE it where the deployment no longer has the path.",
        },
        discard: {
          type: 'boolean',
          default: false,
          description:
            "Discard your changes to the named paths: take the deployment's version whether or not they conflict.",
        },
      },
    },
  );
}

async function resolve(options: ResolveOptions): Promise<void> {
  const { project, logger, patterns, action, interactive } = options;
  await withInterruptSignal((signal) =>
    withProjectDB({ project, logger }, (db) =>
      withProjectDeployment({ db, reads: 'publishing', signal }, async ({ history }) => {
        const draft = checkoutDraft(project.dir, signal);
        const plan = await planDraftUpdate({ draft, history, signal });
        const { conflicts, changes, unmatched } = selectPaths(plan, patterns);
        if (unmatched.length > 0) {
          clack.log.warn(
            `No local change or conflict matches ${unmatched.length} path(s):\n${unmatched.map((pattern) => `  ${pattern}`).join('\n')}`,
          );
        }

        let resolutions: DraftPathResolution[];
        if ('discard' in action) {
          resolutions = [...conflicts, ...changes].map(({ path, draft: expected }) => ({
            path,
            take: 'theirs',
            expected,
          }));
        } else {
          if (changes.length > 0) {
            clack.log.warn(
              `${changes.length} matched path(s) changed only locally, so there is nothing to resolve. Run \`noemata resolve --discard\` to discard the changes:\n${changes.map(({ path }) => `  ${path}`).join('\n')}`,
            );
          }
          if (conflicts.length === 0) {
            clack.outro('No conflicts to resolve.');
            return;
          }
          clack.log.info(formatConflicts(conflicts));
          const chosen = await chooseSides(action.side, conflicts, {
            draft,
            history,
            signal,
            interactive,
          });
          resolutions = chosen;
        }
        if (resolutions.length === 0) {
          clack.outro('Nothing to resolve.');
          return;
        }

        const { results } = await resolveDraftPaths({ draft, history, paths: resolutions, signal });
        reportResolutions(resolutions, results);
        clack.outro(resolveOutcome({ conflicts, resolutions, results }));
      }),
    ),
  );
}

/**
 * Returns a resolution for each conflict. It uses `side` when it is not
 * `null`, and otherwise asks the user for each path in a terminal.
 */
async function chooseSides(
  side: ConflictSide | null,
  conflicts: readonly DraftUpdatePath[],
  options: {
    draft: DraftFileLayer;
    history: DeploymentHistory;
    signal: AbortSignal;
    interactive: boolean;
  },
): Promise<DraftPathResolution[]> {
  if (side !== null) {
    return conflicts.map(({ path, draft: expected }) => ({ path, take: side, expected }));
  }
  if (!options.interactive) {
    clack.log.error('Pass --ours or --theirs to resolve without a terminal.');
    clack.outro('Nothing was resolved.');
    throw new GracefulExitError(1);
  }
  const chosen = await promptResolutions({ conflicts, ...options });
  if (chosen === null) {
    clack.outro('Nothing was resolved.');
    throw new GracefulExitError(1);
  }
  return chosen;
}
