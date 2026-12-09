import * as clack from '@clack/prompts';
import { isAbortError } from '@noemata/std/abort.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { isMachineLocalPath } from '@noemata/cwd/file_store/machine_local_path';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { describeDeclarationLine } from '@noemata/frames/shared/secrets/describe_secret_line.ts';
import { runCLICommand } from '../run_cli_command.ts';
import type { ProjectDB } from '../project/db/project_db.ts';
import { projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { readSecretDeclaration, secretCommandPath } from './secret_declarations.ts';
import { selectedSecretRevision, setSecret, secretRevision } from './secret_operations.ts';
import { readSecretInput } from './read_secret_input.ts';
import { secretErrorMessage } from './secret_error_message.ts';
import { SecretCommandError } from './secret_command_error.ts';
import { secretDependents } from './secret_dependents.ts';
import { withSecretStore } from './with_secret_store.ts';
import { projectCredentialClient, readCredentialStatuses } from './read_credential_statuses.ts';

const USAGE =
  'noemata secret <set|status|delete> <@frames/path.secret.json> [--project <path>], or noemata secret list';

/** Manages credential revisions separately from draft declarations and publication. */
export async function runSecretCommand(): Promise<void> {
  await runCLICommand(
    async ({ args, logger }) => {
      try {
        const [command, inputPath, ...extra] = args.positionals;
        if (
          !['set', 'status', 'delete'].includes(command ?? '') ||
          extra.length > 0 ||
          inputPath === undefined
        ) {
          throw new SecretCommandError(
            `Usage: ${USAGE}. Credential values cannot be passed as arguments.`,
          );
        }
        const file = args.values.file ?? null;
        const stdin = args.values.stdin ?? false;
        const trim = args.values.trim ?? false;
        const revision =
          args.values.revision === undefined ? null : secretRevision(args.values.revision);
        if (
          (file !== null && stdin) ||
          (command !== 'set' && (file !== null || stdin || trim)) ||
          (command === 'set' && revision !== null) ||
          (command !== 'delete' && args.values.yes)
        ) {
          throw new SecretCommandError(
            'Use one input source (--file or --stdin) with set only; --trim applies to set, --revision to status/delete, and --yes to delete.',
          );
        }
        const path = secretCommandPath(inputPath);
        const project = await resolveProject({
          cwd: process.cwd(),
          interactive: false,
          projectDir: args.values.project,
        });
        await withInterruptSignal((signal) =>
          withProjectDB({ project, logger }, async (db) => {
            const files = new HostWorkingDirectory({
              cwd: project.dir,
              hidden: isMachineLocalPath,
            });
            if (command === 'status') {
              clack.log.info(await describeSecret(db, files, path, revision, signal));
              return;
            }
            await withSecretStore(db, path, signal, async (store) => {
              if (command === 'set') {
                const previous = await readSecretDeclaration(files, path, signal);
                const value = await readSecretInput({ file, stdin, trim, signal });
                const stored = await setSecret({
                  files,
                  store,
                  path,
                  previous,
                  value,
                  signal,
                });
                clack.log.success(
                  `Stored ${stored.path}, revision ${stored.revision}; updated the draft declaration.`,
                );
                clack.log.info(
                  isLocalPath(path)
                    ? 'This local declaration is not published.'
                    : 'Run noemata publish to publish the selected revision. Existing credential revisions remain available.',
                );
                return;
              }
              const selected = await selectedSecretRevision(files, path, revision, signal);
              const reference = { path, revision: selected };
              const status = await store.status(reference, signal);
              if (!('stored' in status)) {
                clack.log.info(
                  `${path}, revision ${selected}: ${'deleted' in status ? 'deleted' : 'missing'}.`,
                );
                return;
              }
              clack.log.warn(
                `Deleting ${path}, revision ${selected}, immediately disables subsequent resolution, including published workflows using it. The declaration stays in place. Provider revocation is separate.`,
              );
              const dependents = await secretDependents(
                project.dir,
                path,
                projectSQLDriver(project).viewDialect,
                projectCredentialClient(db),
                signal,
              );
              clack.log.info(
                `Known workflow references in this checkout: ${dependents.workflows.join(', ') || 'none'}. Published and in-flight executions may differ.`,
              );
              if (dependents.incomplete) {
                clack.log.warn(
                  'Some workflow definitions could not be resolved; the reference list is incomplete.',
                );
              }
              if (!args.values.yes) {
                if (!process.stdin.isTTY) {
                  throw new SecretCommandError(
                    'Deletion requires confirmation. Use --yes for non-interactive deletion.',
                  );
                }
                if (
                  !answerOrExit(
                    await clack.confirm({
                      message: 'Delete this credential revision?',
                      initialValue: false,
                      signal,
                    }),
                  )
                ) {
                  throw new GracefulExitError(0);
                }
              }
              await store.delete(reference, status.stored.hash, signal);
              clack.log.success(`Deleted ${path}, revision ${selected}.`);
            });
          }),
        );
      } catch (error) {
        if (error instanceof GracefulExitError) {
          throw error;
        }
        if (isAbortError(error)) {
          clack.log.info('Credential command cancelled.');
          throw new GracefulExitError(130);
        }
        // Storage and input errors can contain raw records or credential material in causes.
        clack.log.error(secretErrorMessage(error));
        throw new GracefulExitError(1);
      }
    },
    {
      usage: USAGE,
      description:
        'Import, inspect, rotate, and delete managed credentials. Values never appear in output; publication remains separate.',
      allowPositionals: true,
      options: {
        project: { type: 'string', short: 'p', description: 'Project directory.' },
        file: { type: 'string', description: 'For set: read the credential from this file.' },
        stdin: { type: 'boolean', description: 'For set: read the credential from stdin.' },
        trim: {
          type: 'boolean',
          description: 'For set: trim input whitespace; otherwise preserve exact input.',
        },
        revision: {
          type: 'string',
          description:
            'For status and delete: the stored revision to address. Without it, the draft declaration selects the revision.',
        },
        yes: {
          type: 'boolean',
          description: 'For delete: confirm immediate credential deletion without a prompt.',
        },
      },
    },
  );
}

async function describeSecret(
  db: ProjectDB,
  files: HostWorkingDirectory,
  path: string,
  revision: string | null,
  signal: AbortSignal,
): Promise<string> {
  const declaration = revision === null ? await readSecretDeclaration(files, path, signal) : null;
  const source =
    revision === null && declaration !== null && 'env' in declaration.definition.source
      ? declaration.definition.source
      : { managed: { revision: await selectedSecretRevision(files, path, revision, signal) } };
  const [status] = await readCredentialStatuses(db, [{ path, source }], signal);
  return describeDeclarationLine({ path, source }, status!);
}
