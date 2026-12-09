import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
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
import { AGENT_READS_FILENAME } from '../testing/test_api_server.ts';
import { createAPIServer } from './create_api_server.ts';

// The error handler logs each error it answers at `error` level, so the test
// prints only `fatal` records.
const logger = new ServerLoggerProvider({ level: 'fatal' }).get();

/** The lifetime of the test process. It is never aborted. */
const signal = new AbortController().signal;

const JANE = { authorization: `Basic ${Buffer.from('jane:secret').toString('base64')}` };

describe('createAPIServer error responses', () => {
  let app: FastifyInstance;
  let workspace: string;
  let deployment: DeploymentRuntime | null = null;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'api-errors-'));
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
      // The server never connects to this host, because every request in this
      // test fails before a handler runs.
      db: {
        clickhouse: {
          hosts: 'http://127.0.0.1:1',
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
      appShell: async () => {
        throw new Error('No page is served here');
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await deployment?.dispose();
    deployment = null;
    await rm(workspace, { recursive: true, force: true });
  });

  const post = (url: string, payload: object): InjectOptions => ({
    method: 'POST',
    url,
    headers: JANE,
    payload,
  });

  it.each<[string, InjectOptions, number, string, string]>([
    [
      'a resolve whose take is outside the enum',
      post('/internal/deployment/resolve', {
        resolutions: [{ path: 'x', take: 'mine', expected: null }],
      }),
      400,
      'bad_request',
      'body/resolutions/0/take Instance does not match any of ["ours","theirs"].',
    ],
    [
      'a resolve whose resolution has no expected',
      post('/internal/deployment/resolve', { resolutions: [{ path: 'x', take: 'ours' }] }),
      400,
      'bad_request',
      'body/resolutions/0 Instance does not have required property "expected".',
    ],
    [
      'a publish with a preview option',
      post('/internal/deployment/publish', { changed: true }),
      400,
      'bad_request',
      'body Unexpected property "changed"',
    ],
    [
      'a preview with a removed plan option',
      post('/internal/deployment/preview', { plans: ['workflows'] }),
      400,
      'bad_request',
      'body Unexpected property "plans"',
    ],
    [
      'a mutate without revision',
      post('/internal/working_directory/mutate', { mutations: [] }),
      400,
      'bad_request',
      'body Instance does not have required property "revision".',
    ],
    [
      'a request whose body is not JSON',
      {
        method: 'POST',
        url: '/internal/deployment/resolve',
        headers: { ...JANE, 'content-type': 'application/json' },
        payload: '{"resolutions":',
      },
      400,
      'bad_request',
      "Body is not valid JSON but content-type is set to 'application/json'",
    ],
    [
      'a request without credentials',
      { method: 'GET', url: '/internal/deployment/status' },
      401,
      'unauthorized',
      'Unauthorized',
    ],
    [
      'a request for an unknown API route',
      { method: 'GET', url: '/internal/nope', headers: JANE },
      404,
      'not_found',
      'Not found',
    ],
  ])('answers %s with the API error body', async (_case, request, statusCode, code, message) => {
    const response = await app.inject(request);

    expect({ statusCode: response.statusCode, body: response.json() }).toEqual({
      statusCode,
      body: { message, code, statusCode, error: message },
    });
  });
});
