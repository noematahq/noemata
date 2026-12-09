import * as clack from '@clack/prompts';
import { runCLICommand } from '../run_cli_command.ts';
import { CHECK_FLAG_OPTIONS } from '../checks/flags.ts';
import { parseProgress } from '../checks/progress_options.ts';
import { projectResourceChecks, projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { reportValidation } from '../validate/report.ts';
import { runEditHook } from '../checks/edit_hook.ts';
import { runFilesTests } from './files.ts';
import { parseTestConfiguration, TEST_FLAG_OPTIONS } from './options.ts';

/** Validates the checkout before running its frame and workflow tests. */
export async function runTest(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      const tests = parseTestConfiguration(args.values);
      if (args.values.hook) {
        await runEditHook({
          logger,
          signal,
          overrides: args.values.overrides,
          tests,
        });
        return;
      }
      const progress = parseProgress(
        args.values.progress,
        args.values['more-progress'] ?? false,
        process.stdout.isTTY === true,
      );
      const fileInputs = args.values.files ?? [];
      if (args.values.changed || fileInputs.length > 0) {
        await runFilesTests({
          logger,
          signal,
          progress,
          fileInputs,
          changed: args.values.changed ?? false,
          projectDir: args.values.project,
          overrides: args.values.overrides,
          ...tests,
        });
        return;
      }
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });
      clack.intro(`Test frames: ${project.name}`);
      // Closes the database connections that credential status reads open.
      await using resources = new AsyncDisposableStack();
      const store = await openCheckoutFrameStore(
        { dir: project.dir, signal },
        {
          overlays: { overrides: args.values.overrides },
          dialect: projectSQLDriver(project).viewDialect,
          resources: projectResourceChecks(project),
          credentials: createProjectCredentialClient(project, logger, resources),
          planner: null,
        },
      );
      const result = await reportValidation(store, progress, {
        projectDir: project.dir,
        cwd: process.cwd(),
      });
      if ('invalid' in result) {
        clack.log.warn('Tests skipped — fix the validation issues above and re-run.');
        return;
      }
      const { runTests } = await import('./run_tests.ts');
      await runTests({ project, store, logger, progress, ...tests });
    },
    {
      allowNegative: true,
      usage:
        'noemata test [--changed] [--files <path|glob>]... [--route <route>]... [--case <json>]... [--window <duration>] [--concurrency <n>] [--no-round-timerange] [--no-triggers] [--progress <spinner|lines>] [--more-progress] [--no-overrides] [--project <path>]',
      description: 'Validate every frame and test it against the live backend.',
      options: { ...CHECK_FLAG_OPTIONS, ...TEST_FLAG_OPTIONS },
    },
  );
}
