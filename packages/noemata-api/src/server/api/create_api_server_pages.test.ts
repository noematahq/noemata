import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import type { BootstrapData } from '../../shared/bootstrap/bootstrap_data.ts';
import { BOOTSTRAP_DATA_KEY } from '../../shared/bootstrap/bootstrap_data.ts';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { AGENT_READS_FILENAME, basicAuthHeader } from '../testing/test_api_server.ts';
import { createAPIServer } from './create_api_server.ts';
import { isPagePath } from './pages/register_page_routes.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();

/** The lifetime of the test process. It is never aborted. */
const signal = new AbortController().signal;

const JANE = { authorization: `Basic ${Buffer.from('jane:secret').toString('base64')}` };

/**
 * Tests the pages of an `fs.local` server that accepts a session or a Basic
 * header and connects with the request's credentials.
 */
describe('createAPIServer pages', () => {
  let app: FastifyInstance;
  let workspace: string;
  let deployment: DeploymentRuntime | null = null;
  let clickhouse: StubClickHouse;

  beforeAll(async () => {
    // The stub rejects `mallory` as ClickHouse rejects a wrong password.
    clickhouse = await startStubClickHouse({ rejectedUsers: ['mallory'] });
    workspace = await mkdtemp(join(tmpdir(), 'api-pages-'));
    const config: SingleTenantAppConfig = {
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
      // Pages on an `fs.local` server read no deployment data. The server
      // checks Basic credentials against ClickHouse before building the auth context.
      db: {
        clickhouse: {
          hosts: clickhouse.url,
          instance_identity: TEST_INSTANCE_IDENTITY,
        },
      },
      telemetry: { enabled: false },
    };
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
      appShell: async () => '<html><head></head><body></body></html>',
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await deployment?.dispose();
    deployment = null;
    await rm(workspace, { recursive: true, force: true });
    await clickhouse.close();
  });

  /**
   * Returns the status, whether the response is a page, and the user and layer
   * ids of the page's auth context.
   */
  async function load(url: string, headers: Record<string, string> = {}) {
    const response = await app.inject({ method: 'GET', url, headers });
    const match = response.body.match(
      new RegExp(`window\\.${BOOTSTRAP_DATA_KEY}=(.*?)</script>`, 's'),
    );
    const data: BootstrapData | null = match === null ? null : JSON.parse(match[1]!);
    return {
      status: response.statusCode,
      page: data !== null,
      user: data?.auth_context?.user ?? null,
      layers: data?.auth_context?.file_layers.map(({ id }) => id) ?? null,
    };
  }

  it("includes the signed-in user's auth context in each page", async () => {
    const pages = ['/', '/@frames', '/@frames/services/checkout', '/render/@frames/x', '/login'];
    const loaded = await Promise.all(pages.map((url) => load(url, JANE)));
    expect(Object.fromEntries(pages.map((url, index) => [url, loaded[index]]))).toEqual(
      Object.fromEntries(
        pages.map((url) => [
          url,
          { status: 200, page: true, user: { username: 'jane' }, layers: ['disk', 'deployment'] },
        ]),
      ),
    );
  });

  it('serves a page without an auth context when credentials are absent or rejected', async () => {
    const withoutContext = { status: 200, page: true, user: null, layers: null };
    expect([
      await load('/login'),
      await load('/', { authorization: basicAuthHeader('mallory', 'secret') }),
    ]).toEqual([withoutContext, withoutContext]);
  });

  it('serves a page to a navigation from a link on another site', async () => {
    const crossSite = { ...JANE, 'sec-fetch-site': 'cross-site' };
    expect({
      frame: await load('/@frames/services', crossSite),
      otherPath: await load('/settings', crossSite),
    }).toMatchObject({
      frame: { status: 200, page: true, user: { username: 'jane' } },
      otherPath: { status: 200, page: true },
    });
  });

  it('serves any other path without an extension as a page without a context', async () => {
    expect(await load('/nowhere', JANE)).toEqual({
      status: 200,
      page: true,
      user: null,
      layers: null,
    });
  });

  it('answers an unknown API path and a missing asset with a 404', async () => {
    expect([await load('/internal/nowhere', JANE), await load('/assets/app-1a2b.js')]).toEqual([
      { status: 404, page: false, user: null, layers: null },
      { status: 404, page: false, user: null, layers: null },
    ]);
  });
});

describe('isPagePath', () => {
  it("matches the app's pages and none of the paths that the dev server or the API serves", () => {
    const paths = [
      '/',
      '/login',
      '/@frames',
      '/@frames/docs/notes.md',
      '/render/@frames/x',
      '/@vite/client',
      '/@id/virtual:pwa-register/react',
      '/internal/auth/context',
      '/assets/app-1a2b.js',
      '/loginx',
    ];
    expect(Object.fromEntries(paths.map((path) => [path, isPagePath(path)]))).toEqual({
      '/': true,
      '/login': true,
      '/@frames': true,
      '/@frames/docs/notes.md': true,
      '/render/@frames/x': true,
      '/@vite/client': false,
      '/@id/virtual:pwa-register/react': false,
      '/internal/auth/context': false,
      '/assets/app-1a2b.js': false,
      '/loginx': false,
    });
  });
});
