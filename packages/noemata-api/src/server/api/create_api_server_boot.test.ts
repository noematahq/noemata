import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDeploymentRuntime,
  type DeploymentRuntime,
} from '@noemata/deployment/deployment_runtime.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { OTLPUpstreamConfigError } from '@noemata/deployment/telemetry/otlp_errors.ts';
import { initializeLocalDeployment } from '@noemata/deployment/storage/testing/initialize_local_deployment.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { readServerSentEvents } from '@noemata/api-client/server_sent_events.ts';
import type { ChangeStreamEventDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { AgentSessionServiceSlot } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { AGENT_READS_FILENAME } from '../testing/test_api_server.ts';
import type { AppShell } from './app_shell_fallback.ts';
import { createAPIServer } from './create_api_server.ts';
import type { HTTP2ServerOptions } from './create_tracing_http2_server_factory.ts';

const logger = new ServerLoggerProvider({ level: 'fatal' }).get();

const BASIC_AUTH = `Basic ${Buffer.from('default:').toString('base64')}`;

/** The lifetime of the test process. It is never aborted. */
const signal = new AbortController().signal;

interface StubClickHouse {
  url: string;
  /** The method and URL of each request, `/ping` included. */
  requests: string[];
  /** The number of open connections that carried a statement. */
  statementConnections: () => number;
  close: () => Promise<void>;
}

/**
 * A ClickHouse HTTP interface that records its requests. It counts only the
 * connections that carried a statement, because a channel sends `/ping`
 * through `fetch` and statements through its own sockets.
 */
async function startStubClickHouse(): Promise<StubClickHouse> {
  const requests: string[] = [];
  const statementSockets = new Set<Socket>();
  const server: Server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    let statement = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      statement += chunk;
    });
    request.on('end', () => {
      if (request.url === '/ping') {
        response.writeHead(200, { 'keep-alive': 'timeout=30, max=9999' }).end('Ok.\n');
        return;
      }
      const { socket } = request;
      if (!statementSockets.has(socket)) {
        statementSockets.add(socket);
        socket.on('close', () => statementSockets.delete(socket));
      }
      if (/^SELECT 1\s+FORMAT TabSeparated\s*$/.test(statement)) {
        response.end('1\n');
      } else {
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    statementConnections: () => statementSockets.size,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function buildConfig(
  clickhouseUrl: string,
  workspace: string,
  telemetry: SingleTenantAppConfig['telemetry'] = { enabled: false },
): SingleTenantAppConfig {
  return {
    ...testAppSingleTenantConfig,
    fs: { local: {} },
    coordination: { local: { path: join(workspace, 'coordination') } },
    instance_id: 'test-api-instance',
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
        hosts: clickhouseUrl,
        instance_identity: TEST_INSTANCE_IDENTITY,
      },
    },
    telemetry,
  };
}

/**
 * Opens the server's change stream on `port` and yields events other than
 * changed-path batches. The disk watcher can report paths changed during
 * initialization.
 */
async function* openChangeStream(
  port: number,
  signal: AbortSignal,
): AsyncGenerator<ChangeStreamEventDTO, void, undefined> {
  const response = await fetch(`http://127.0.0.1:${port}/internal/working_directory/changes`, {
    headers: { authorization: BASIC_AUTH },
    signal,
  });
  expect(response.status).toBe(200);
  if (response.body === null) {
    throw new Error('The change stream has no body');
  }
  for await (const event of readServerSentEvents<ChangeStreamEventDTO>(response.body)) {
    if (!('changed' in event)) {
      yield event;
    }
  }
}

describe('createAPIServer boot and close', () => {
  let clickhouse: StubClickHouse;
  let workspace: string;
  let deployment: DeploymentRuntime | null = null;
  let app: FastifyInstance | undefined;
  /** Disconnects the change stream that a test opened. */
  let changes: AbortController | undefined;

  beforeEach(async () => {
    clickhouse = await startStubClickHouse();
    workspace = await mkdtemp(join(tmpdir(), 'api-boot-'));
  });

  afterEach(async () => {
    changes?.abort();
    changes = undefined;
    await app?.close();
    app = undefined;
    await deployment?.dispose();
    deployment = null;
    await rm(workspace, { recursive: true, force: true });
    await clickhouse.close();
  });

  /** Publishes the first revision and clears the requests that the publication made. */
  async function initialize(config: SingleTenantAppConfig): Promise<void> {
    await initializeLocalDeployment({ config, projectDir: workspace, logger, signal });
    clickhouse.requests.length = 0;
  }

  async function boot(
    config: SingleTenantAppConfig,
    http2?: HTTP2ServerOptions,
    appShell: AppShell | null = async () => '<html><head></head><body></body></html>',
  ) {
    deployment = await createDeploymentRuntime({
      config,
      projectDir: workspace,
      logger,
      signal: null,
    });
    return createAPIServer({
      logger,
      deployment,
      agentReadsFilename: AGENT_READS_FILENAME,
      agentSessionService: new AgentSessionServiceSlot(),
      http2,
      appShell,
    });
  }

  it('serves an API without browser pages or a scheduler, even with workflows enabled', async () => {
    const config = { ...buildConfig(clickhouse.url, workspace), workflows: { enabled: true } };
    await initialize(config);
    app = await boot(config, undefined, null);
    const [api, page] = await Promise.all([
      app.inject({
        method: 'GET',
        url: '/internal/auth/current_user',
        headers: { authorization: BASIC_AUTH },
      }),
      app.inject({ method: 'GET', url: '/' }),
    ]);
    expect({
      api: { status: api.statusCode, body: api.json() },
      page: page.statusCode,
      // Remove the query string, which contains the query ID.
      databaseRequests: clickhouse.requests.map((request) => request.split('?')[0]),
    }).toEqual({
      api: { status: 200, body: { user: { username: 'default' } } },
      page: 404,
      // The POST checks the API request's Basic header.
      databaseRequests: ['GET /ping', 'POST /'],
    });
  });

  it('ends the boot on an invalid config before it connects to ClickHouse', async () => {
    const config = buildConfig(clickhouse.url, workspace, {
      collector: { hosts: ['http://127.0.0.1:4318', 'http://127.0.0.1:4319'] },
    });
    await initialize(config);

    await expect(boot(config)).rejects.toBeInstanceOf(OTLPUpstreamConfigError);
    expect(clickhouse.requests).toEqual([]);
  });

  it('ends the boot on a TLS key that does not parse before it connects to ClickHouse', async () => {
    const config = buildConfig(clickhouse.url, workspace);
    await initialize(config);

    const tls = { key: Buffer.from('not a key'), cert: Buffer.from('not a certificate') };
    await expect(boot(config, { tls, dev: false })).rejects.toThrow();
    expect(clickhouse.requests).toEqual([]);
  });

  it('keeps shared ClickHouse connections until the deployment is disposed', async () => {
    const config = buildConfig(clickhouse.url, workspace);
    await initialize(config);
    app = await boot(config);
    // Login validates the credentials with a statement through a channel.
    const response = await app.inject({
      method: 'POST',
      url: '/internal/auth/login',
      payload: { basic: { username: 'default', password: '' } },
    });
    expect({
      status: response.statusCode,
      connections: clickhouse.statementConnections(),
    }).toEqual({ status: 200, connections: 1 });

    await app.close();
    app = undefined;
    expect(clickhouse.statementConnections()).toBe(1);
    await deployment?.dispose();
    deployment = null;
    await vi.waitFor(() => expect(clickhouse.statementConnections()).toBe(0));
  });

  it('ends its open change streams when the server closes', async () => {
    const config = buildConfig(clickhouse.url, workspace);
    await initialize(config);
    app = await boot(config);
    await app.listen({ port: 0, host: '127.0.0.1' });
    changes = new AbortController();
    const events = openChangeStream((app.server.address() as AddressInfo).port, changes.signal);
    // The server sends `ready` after subscribing every source of the stream.
    // A stream that ends before then fails here instead of timing out below.
    expect(await events.next()).toEqual({
      done: false,
      value: { ready: { head: expect.any(String) } },
    });

    await app.close();
    app = undefined;
    expect(await events.next()).toEqual({ done: true, value: undefined });
  });
});
