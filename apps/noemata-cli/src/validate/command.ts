import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { projectResourceChecks, projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { CHECK_FLAG_OPTIONS } from '../checks/flags.ts';
import { parseProgress } from '../checks/progress_options.ts';
import { runEditHook } from '../checks/edit_hook.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { reportIntegrationDrift } from '../integrations/integration_drift.ts';
import { runFilesValidation } from './files.ts';
import { reportValidation } from './report.ts';

/** Runs static checkout validation or the configured edit hook. */
export async function runValidate(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      if (args.values.hook) {
        await runEditHook({ logger, signal, overrides: args.values.overrides, tests: null });
        return;
      }
      const progress = parseProgress(
        args.values.progress,
        args.values['more-progress'] ?? false,
        process.stdout.isTTY === true,
      );
      const fileInputs = args.values.files ?? [];
      if (args.values.changed || fileInputs.length > 0) {
        await runFilesValidation({
          logger,
          signal,
          progress,
          fileInputs,
          changed: args.values.changed ?? false,
          projectDir: args.values.project,
          overrides: args.values.overrides,
        });
        return;
      }
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });
      clack.intro(`Validate frames: ${project.name}`);
      // Before the frames: an invalid frame ends the command.
      const { unserved } = await reportIntegrationDrift(project, logger);
      // Closes the database connections that credential status checks open.
      await using resources = new AsyncDisposableStack();
      const store = await openCheckoutFrameStore(
        { dir: project.dir, signal },
        {
          overlays: { overrides: args.values.overrides },
          dialect: projectSQLDriver(project).viewDialect,
          resources: projectResourceChecks(project),
          planner: null,
          credentials: createProjectCredentialClient(project, logger, resources),
        },
      );
      const result = await reportValidation(store, progress, {
        projectDir: project.dir,
        cwd: process.cwd(),
      });
      if ('invalid' in result) {
        return;
      }
      const { warningCount } = result.valid;
      if (unserved) {
        clack.outro(
          'Frame packs were installed at a schema version this build no longer serves. Run `noemata integration reinstall`.',
        );
        throw new GracefulExitError(1);
      }
      clack.outro(
        warningCount > 0
          ? `All frames are valid (${warningCount} warning${warningCount === 1 ? '' : 's'}).`
          : 'All frames are valid.',
      );
    },
    {
      allowNegative: true,
      usage:
        'noemata validate [--changed] [--files <path|glob>]... [--progress <spinner|lines>] [--more-progress] [--no-overrides] [--project <path>]',
      description:
        'Validate every frame statically without connecting to the backend, and report installed integration content that differs from what `noemata integration reinstall` would write.',
      options: CHECK_FLAG_OPTIONS,
    },
  );
}
