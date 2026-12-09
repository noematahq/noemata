import { randomUUID } from 'node:crypto';
import { withHash } from '@noemata/cwd/file_system';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { parseConnectorRef } from '@noemata/frames-schema/connectors/connector_ref.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import type { HTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { runWorkflow } from '@noemata/frames/shared/workflows/runtime/run_workflow.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import {
  checkCredentials,
  credentialProblem,
  type CredentialCheck,
  type CredentialStops,
} from '../secret/credential_check.ts';
import { CredentialCheckError } from '../secret/credential_check_error.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { connectorFailureMessage } from './connector_failure_message.ts';
import { ConnectorTestError } from './connector_test_error.ts';

export interface ConnectorTestOptions {
  dir: string;
  /** The connector entry, `@frames/<path>.connectors.json#<name>`. */
  ref: string;
  /** Invocation input, validated against the connector's `input` schema. */
  input: Record<string, unknown>;
  db: DBEngine;
  http: HTTPService;
  /** Checks the credentials that the connector's secret declarations select. */
  credentials: CredentialClient;
  /**
   * Receives the availability of every credential the connector reads, before
   * any request. Throwing stops the test.
   */
  onCredentials(checks: CredentialCheck[]): void;
  signal: AbortSignal;
}

/**
 * Invoke a checkout connector through an injected workflow. The workflow pins
 * the connector as a scheduled run does and does not persist run state.
 */
export async function testConnector(
  options: ConnectorTestOptions,
): Promise<'completed' | 'previewed'> {
  const { ref, signal } = options;
  const parsed = parseConnectorRef(ref);
  if (
    parsed === null ||
    !parsed.fileId.startsWith('@frames/') ||
    ref.split('/').some((part) => part === '..' || part === '.')
  ) {
    throw new ConnectorTestError('Use a full @frames/path.connectors.json#name reference.');
  }
  const id = randomUUID();
  const path = `@frames/${isLocalPath(parsed.fileId) ? '.local/' : ''}connector-test-${id}.workflows.json`;
  const store = await openCheckoutFrameStore(
    {
      dir: options.dir,
      signal,
      files: [
        withHash({
          path,
          contents: {
            string: JSON.stringify({
              workflows: {
                test: {
                  title: 'Connector test',
                  enabled: true,
                  schedule: false,
                  execute: {
                    steps: [
                      { '@expr/from_rows': [{}] },
                      { '@expr/connect': { ref, params: options.input } },
                    ],
                  },
                },
              },
            }),
          },
        }),
      ],
    },
    { dialect: options.db.viewDialect, credentials: options.credentials, planner: null },
  );
  try {
    const listing = await store.listWorkflows();
    const entry = listing.entries.find((entry) => entry.path === path);
    if (!entry || listing.errors.has(path)) {
      throw new ConnectorTestError(
        'Cannot resolve the connector and its dependencies. Check the connectors file, its template, and its secret declarations; shared connectors cannot access local secrets or local connectors.',
      );
    }
    await checkConnectorCredentials(entry.resolved.definition.secret_sources ?? {}, options);
    // A connector test runs without a host frame, on the runtime host's instance of the empty view.
    using host = new WorkflowRuntimeHost(options.db, store);
    using lease = host.leaseUnhosted(entry.resolved);
    const outcome = await runWorkflow(lease.instance, {
      runId: id,
      window: null,
      state: null,
      completed: [],
      progress: null,
      onStepCompleted: async () => {},
      onProgress: async () => {},
      signal,
      timeoutMs: 60_000,
      lookbackLimitMs: null,
      engine: options.db,
      services: {
        http: options.http,
        // The agent sessions belong to a running server, so a connector test starts none.
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        log: () => {},
        emit: { available: false, send: () => {} },
      },
      workspace: store,
      registries: createWorkflowRegistries(),
    });
    signal.throwIfAborted();
    if ('completed' in outcome) {
      return 'completed';
    }
    if ('previewed' in outcome) {
      return 'previewed';
    }
    throw new ConnectorTestError(
      'failed' in outcome
        ? connectorFailureMessage(outcome.failed.error)
        : 'Connector test did not complete.',
    );
  } finally {
    store.dispose();
  }
}

/**
 * Checks every credential that the connector reads, in one call, and passes
 * the checks to `onCredentials`.
 */
async function checkConnectorCredentials(
  sources: Record<string, SecretDefinition>,
  options: ConnectorTestOptions,
): Promise<void> {
  const declarations = Object.entries(sources).map(([path, { source }]) => ({ path, source }));
  let checks: CredentialCheck[];
  try {
    checks = await checkCredentials(options.credentials, declarations, options.signal);
  } catch (error) {
    if (CredentialCheckError.is(error)) {
      throw new ConnectorTestError(error.message);
    }
    throw error;
  }
  if (checks.length > 0) {
    options.onCredentials(checks);
  }
}

/** A request cannot authenticate without the credential; the run reports an `unavailable` one itself. */
const CONNECTOR_TEST_STOPS: CredentialStops = ['missing', 'deleted'];

/**
 * Throws {@link ConnectorTestError} when a credential in `checks` is missing
 * or deleted. An `unavailable` credential is left to the run, which reports
 * whether this host can read it.
 */
export function assertCredentialsAvailable(checks: readonly CredentialCheck[]): void {
  const problems = checks.flatMap((check) => {
    const problem = credentialProblem(check, CONNECTOR_TEST_STOPS);
    return problem === null ? [] : [`${check.declaration.path}: ${problem}`];
  });
  if (problems.length > 0) {
    throw new ConnectorTestError(`Cannot test the connector. ${problems.join('; ')}.`);
  }
}
