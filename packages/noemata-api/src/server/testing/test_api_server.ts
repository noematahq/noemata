import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import {
  createDeploymentRuntime,
  type DeploymentRuntime,
} from '@noemata/deployment/deployment_runtime.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { initializeLocalDeployment } from '@noemata/deployment/storage/testing/initialize_local_deployment.ts';
import {
  AgentSessionServiceSlot,
  type AgentSessionService,
} from '@noemata/frames/shared/effects/agent_session_service.ts';
import { createAPIServer } from '../api/create_api_server.ts';
import type { TLSCertificate } from '../tls.ts';

/** The `Authorization` value for a set of Basic credentials. */
export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

/** Basic credentials of ClickHouse's `default` user, which has no password. */
export const BASIC_AUTH = basicAuthHeader('default', '');

/** The entry script of the Claude Code read process, for a server whose test starts no read. */
export const AGENT_READS_FILENAME = new URL('../api/agent/agent_reads.ts', import.meta.url);

/** The lifetime of the test process. It is never aborted. */
const signal = new AbortController().signal;

export interface TestAPIServerOptions {
  /** The URL of the ClickHouse the server connects to, such as a stub from `startStubClickHouse`. */
  clickhouseUrl: string;
  /** Serves HTTP/2 over TLS with this certificate, as `serve.ts` does when one is configured. */
  http2?: TLSCertificate;
  /** Config fields that replace the test defaults. */
  config?: Partial<SingleTenantAppConfig>;
  /**
   * `fatal` for a test whose requests are refused on purpose, because the
   * server logs each refusal as an error. Defaults to `error`.
   */
  logLevel?: 'error' | 'fatal';
  /**
   * The entry script of the agent read process. Defaults to the Claude Code
   * script; a test passes a script that reads nothing from the host.
   */
  agentReadsFilename?: URL;
  /** Claude Code's configuration directory; defaults to an empty directory in the test workspace. */
  claudeConfigDir?: string;
}

export interface TestAPIServer {
  app: FastifyInstance;
  /** The project directory, which holds the draft of an `fs.local` deployment. */
  workspace: string;
  /** The service that the server gives workflow steps for `@expr/agent_session`. */
  agentSessions: AgentSessionService;
  /** Starts listening on a free loopback port and returns the port. */
  listen(): Promise<number>;
  /** Closes the server and removes its workspace. */
  dispose(): Promise<void>;
}

/**
 * Builds the API server over a local deployment in a new temporary workspace,
 * with `fs.local` and local coordination. The server accepts a session or a
 * Basic header, and runs a request's statements with the request's
 * credentials. The server is ready to answer `inject` requests.
 */
export async function createTestAPIServer(options: TestAPIServerOptions): Promise<TestAPIServer> {
  const workspace = await mkdtemp(join(tmpdir(), 'api-instance-'));
  const removeWorkspace = () => rm(workspace, { recursive: true, force: true, maxRetries: 3 });
  const logger = new ServerLoggerProvider({ level: options.logLevel ?? 'error' }).get();
  const config: SingleTenantAppConfig = {
    ...testAppSingleTenantConfig,
    fs: { local: {} },
    coordination: { local: { path: join(workspace, 'coordination') } },
    instance_id: 'test-api-instance',
    // `rewriteUrl` builds a URL from hostname:port, so the port has to be the
    // resolved number it is by request time — `start.ts` writes it back over
    // the `'auto'` default before the server ever listens.
    api: {
      ...testAppSingleTenantConfig.api,
      server: { ...testAppSingleTenantConfig.api.server, port: 3000 },
      authentication: [
        { sign_in: { run_as: 'user', verify: 'sign_in' } },
        { basic: { run_as: 'user' } },
      ],
    },
    db: {
      clickhouse: {
        hosts: options.clickhouseUrl,
        instance_identity: TEST_INSTANCE_IDENTITY,
      },
    },
    telemetry: { enabled: false },
    ...options.config,
  };
  let deployment: DeploymentRuntime | null = null;
  try {
    // The server does not start for a deployment without a revision.
    await initializeLocalDeployment({ config, projectDir: workspace, logger, signal });
    deployment = await createDeploymentRuntime({
      config,
      projectDir: workspace,
      logger,
      signal: null,
    });
    const agentSessionService = new AgentSessionServiceSlot();
    const app = await createAPIServer({
      logger,
      deployment,
      agentSessionService,
      appShell: async () => {
        throw new Error('No page is served in these tests');
      },
      agentReadsFilename: options.agentReadsFilename ?? AGENT_READS_FILENAME,
      // An empty registry: the tests must not see the developer's live Claude Code sessions.
      claudeConfigDir: options.claudeConfigDir ?? join(workspace, 'claude'),
      ...(options.http2 ? { http2: { tls: options.http2, dev: false } } : {}),
    });
    await app.ready();
    return {
      app,
      workspace,
      agentSessions: agentSessionService.service,
      listen: async () => {
        await app.listen({ port: 0, host: '127.0.0.1' });
        return (app.server.address() as AddressInfo).port;
      },
      dispose: async () => {
        try {
          await app.close();
        } finally {
          await deployment?.dispose();
          await removeWorkspace();
        }
      },
    };
  } catch (error) {
    await deployment?.dispose();
    await removeWorkspace();
    throw error;
  }
}
