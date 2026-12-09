import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDeploymentRuntime,
  type DeploymentRuntime,
} from '@noemata/deployment/deployment_runtime.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { initializeLocalDeployment } from '@noemata/deployment/storage/testing/initialize_local_deployment.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { AgentSessionServiceSlot } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { startStubCollector, type StubCollector } from '../otlp/testing/stub_collector.ts';
import { AGENT_READS_FILENAME } from '../testing/test_api_server.ts';
import { createAPIServer } from './create_api_server.ts';

function buildConfig(collectorUrl: string | undefined, workspace: string): SingleTenantAppConfig {
  return {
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
    },
    // Never connected to: no OTLP route touches the database.
    db: {
      clickhouse: {
        hosts: 'http://127.0.0.1:1',
        instance_identity: TEST_INSTANCE_IDENTITY,
      },
    },
    telemetry: collectorUrl ? { collector: { hosts: collectorUrl } } : { enabled: false },
  };
}

const logger = new ServerLoggerProvider({ level: 'error' }).get();

/** The lifetime of the test process. It is never aborted. */
const signal = new AbortController().signal;

/**
 * The browser posts to `/internal/otlp/v1/traces`, but the routes are declared
 * under the `/t/:tenantId/n/:namespaceId` prefix and only reachable because
 * `rewriteUrl` injects those segments. That indirection is invisible to a test
 * that registers the plugin directly, so it is covered here against the real
 * server.
 */
describe('createAPIServer OTLP routing', () => {
  let collector: StubCollector;
  let app: FastifyInstance | undefined;
  let workspace: string;
  let deployment: DeploymentRuntime | null = null;

  async function buildServer(collectorUrl: string | undefined): Promise<FastifyInstance> {
    workspace = await mkdtemp(join(tmpdir(), 'api-instance-'));
    // The server does not start for a deployment without a revision.
    const config = buildConfig(collectorUrl, workspace);
    await initializeLocalDeployment({ config, projectDir: workspace, logger, signal });
    deployment = await createDeploymentRuntime({
      config,
      projectDir: workspace,
      logger,
      signal: null,
    });
    app = await createAPIServer({
      logger,
      deployment,
      agentReadsFilename: AGENT_READS_FILENAME,
      agentSessionService: new AgentSessionServiceSlot(),
      // Never reached: every request here is an OTLP POST, not a client route.
      appShell: async () => {
        throw new Error('No page is served here');
      },
    });
    await app.ready();
    return app;
  }

  beforeEach(async () => {
    collector = await startStubCollector();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await deployment?.dispose();
    deployment = null;
    await rm(workspace, { recursive: true, force: true });
    await collector.close();
  });

  it('routes the browser’s /internal/otlp path through to the collector', async () => {
    const server = await buildServer(collector.url);

    const response = await server.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ resourceSpans: [] }),
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports.map((e) => e.url)).toEqual(['/v1/traces']);
  });

  it('does not require authentication, so pre-login telemetry is kept', async () => {
    // `testAppSingleTenantConfig` uses the `sign_in` authentication, under which an
    // unauthenticated API request 401s. Telemetry starts on first paint, before
    // any login, so these routes deliberately sit outside that gate.
    const server = await buildServer(collector.url);

    const response = await server.inject({
      method: 'POST',
      url: '/internal/otlp/v1/logs',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ resourceLogs: [] }),
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports.map((e) => e.url)).toEqual(['/v1/logs']);
  });

  it('serves no OTLP routes when telemetry is disabled', async () => {
    const server = await buildServer(undefined);

    const response = await server.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

    expect(response.statusCode).toBe(404);
    expect(collector.exports).toEqual([]);
  });
});
