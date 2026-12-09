import { readFile } from 'node:fs/promises';
import { log } from '@clack/prompts';
import { createSecretCapability } from '@noemata/deployment/secrets/create_secret_capability.ts';
import type { CredentialStore } from '@noemata/secrets/server/credential_store.ts';
import { createHTTPTransport } from '@noemata/deployment/http/create_http_transport.ts';
import {
  createHTTPService,
  createPreviewHTTPService,
} from '@noemata/frames/shared/effects/http_service.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { isAbortError } from '@noemata/std/abort.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDBEngine } from '../project/db/with_project_db_engine.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { withSecretStore } from '../secret/with_secret_store.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import { ConnectorTestError } from './connector_test_error.ts';
import { assertCredentialsAvailable, testConnector } from './test_connector.ts';

/** Invokes a checkout connector; a dry run captures requests without sending them. */
export async function runConnectorCommand(): Promise<void> {
  await runCLICommand(
    async ({ args, logger }) => {
      try {
        const [command, ref, ...extra] = args.positionals;
        if (command !== 'test' || !ref || extra.length > 0) {
          throw new ConnectorTestError(
            'Usage: noemata connector <list | test <@frames/path.connectors.json#name> [--input file.json] [--dry-run]> [--project <path>]',
          );
        }
        const input: unknown = args.values.input
          ? JSON.parse(await readFile(args.values.input, 'utf8'))
          : {};
        if (!isPlainObject(input)) {
          throw new ConnectorTestError('The input file must contain a JSON object.');
        }
        const project = await resolveProject({
          cwd: process.cwd(),
          interactive: false,
          projectDir: args.values.project,
        });
        await withInterruptSignal((signal) =>
          withProjectDB({ project, logger }, async (db) => {
            const config = await db.serverConfig();
            const managed: Pick<CredentialStore, 'read'> = {
              read: (reference, signal) =>
                withSecretStore(db, reference.path, signal, (store) =>
                  store.read(reference, signal),
                ),
            };
            const secrets = createSecretCapability(await db.secretEnvironment(), managed, managed);
            const dryRun = args.values['dry-run'] ?? false;
            const http = dryRun
              ? createPreviewHTTPService((request) => log.info(JSON.stringify(request)))
              : createHTTPService(createHTTPTransport(config.workflows.http), secrets);
            log.info(
              dryRun
                ? 'Dry run of the connector. Credential availability is checked, but network access is not tested; response-dependent steps will stop.'
                : 'Testing the connector. This sends real HTTP requests. Workflow state and response payloads are not saved.',
            );
            const result = await withProjectDBEngine({ db }, (engine) =>
              testConnector({
                dir: project.dir,
                ref,
                input,
                db: engine,
                http,
                credentials: projectCredentialClient(db),
                onCredentials: (checks) => {
                  for (const { line, status } of checks) {
                    if (status === 'available') {
                      log.info(line);
                    } else {
                      log.warn(line);
                    }
                  }
                  // A dry run stops where the real run stops, although it reads no credential value.
                  assertCredentialsAvailable(checks);
                },
                signal,
              }),
            );
            log.success(
              result === 'previewed'
                ? 'Dry run stopped at the first HTTP request.'
                : 'Connector completed.',
            );
          }),
        );
      } catch (error) {
        if (error instanceof GracefulExitError) {
          throw error;
        }
        if (isAbortError(error)) {
          log.info('Connector test cancelled.');
          throw new GracefulExitError(130);
        }
        log.error(
          ConnectorTestError.is(error)
            ? error.message
            : 'Connector test could not complete. Check project configuration, database connectivity, and the input file. Error details are withheld because they can contain credentials.',
        );
        throw new GracefulExitError(1);
      }
    },
    {
      usage: 'noemata connector test <@frames/path.connectors.json#name>',
      description:
        'Invoke a checkout connector with real HTTP requests, or capture its first request in a dry run.',
      allowPositionals: true,
      options: {
        project: { type: 'string', short: 'p', description: 'Project directory.' },
        input: {
          type: 'string',
          description:
            "JSON file with the invocation input, validated against the connector's input schema.",
        },
        'dry-run': {
          type: 'boolean',
          description:
            'Capture a redacted request without reading credential values or sending it. Stops on a missing or deleted credential, as a real run does.',
        },
      },
    },
  );
}
