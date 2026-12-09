import { tmpdir } from 'node:os';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { SILENT_LOGGER, type Logger } from '@noemata/telemetry/logger';
import { ATTR_NOEMATA_NAMESPACE_ID, ATTR_NOEMATA_TENANT_ID } from '@noemata/telemetry/semconv';
import { NotFoundError } from '@noemata/tinyschema/oats';
import { FastifyRequestContextPlugin } from '../../fastify/fastify_request_context_plugin.ts';
import { AgentSessions } from '../agent/agent_sessions.ts';
import { registerLoopbackHostCheck } from '../loopback_host_check.ts';
import { createAPIContextPlugin } from './api_context_plugin.ts';

const config: SingleTenantAppConfig = {
  ...testAppSingleTenantConfig,
  db: { clickhouse: { hosts: 'http://127.0.0.1:9', instance_identity: TEST_INSTANCE_IDENTITY } },
};

/** Database channels for requests that never query the database. */
const channels: DBChannels = {
  for: async () => ({
    address: 'http://127.0.0.1:9',
    as: () => {
      throw new Error('No request in this test queries the database');
    },
    ping: async () => ({ success: true }),
    close: async () => {},
  }),
  close: async () => {},
};

/** An `info` message with the bindings of the logger that wrote it. */
type Line = Record<string, unknown>;

/** A logger that records each `info` message as a {@link Line}. */
function recordingLogger(lines: Line[], bindings: Line = {}): Logger {
  return {
    ...SILENT_LOGGER,
    info: (...args: unknown[]) => {
      lines.push({ ...bindings, message: args.at(-1) });
    },
    child: (record?: Line | string) =>
      recordingLogger(lines, { ...bindings, ...(typeof record === 'object' ? record : {}) }),
  };
}

/** A Fastify logger that records errors, including errors from hooks. */
function recordingFastifyLogger(errors: unknown[]): FastifyBaseLogger {
  const ignore = () => {};
  const log: FastifyBaseLogger = {
    level: 'error',
    silent: ignore,
    trace: ignore,
    debug: ignore,
    info: ignore,
    warn: ignore,
    error: (...args: unknown[]) => {
      errors.push(args.at(-1));
    },
    fatal: ignore,
    child: () => log,
  };
  return log;
}

describe('createAPIContextPlugin access log', () => {
  const lines: Line[] = [];
  const errors: unknown[] = [];
  const agentSessions = new AgentSessions({
    projectDir: tmpdir(),
    logger: SILENT_LOGGER,
    agents: [],
    workerFilename: new URL('../agent/agent_reads.ts', import.meta.url),
    draftPaths: async () => [],
    heldSessionIds: async () => new Set(),
  });
  const app = Fastify({ loggerInstance: recordingFastifyLogger(errors) });

  beforeAll(async () => {
    // Match `createAPIServer` so refused requests have `request.context` in `onResponse`.
    await app.register(FastifyRequestContextPlugin);
    registerLoopbackHostCheck(app, config);
    app.register(
      async (instance) => {
        instance
          .withRequestContext(
            createAPIContextPlugin({
              getTenantConfig: async (tenantId) => {
                if (tenantId !== 'acme') {
                  throw new NotFoundError();
                }
                return config;
              },
              channels,
              logger: recordingLogger(lines),
              agentSessions,
              projectDir: tmpdir(),
              secretEnvironment: null,
            }),
          )
          .get('/ping', async () => 'pong');
      },
      { prefix: '/t/:tenantId/n/:namespaceId' },
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    agentSessions.close();
  });

  /** Sends one request and returns its status with what the plugin and Fastify logged for it. */
  async function request(tenantId: string, host: string) {
    const response = await app.inject({
      method: 'GET',
      url: `/t/${tenantId}/n/main/ping`,
      headers: { host },
    });
    return { status: response.statusCode, lines: lines.splice(0), errors: errors.splice(0) };
  }

  it('writes one line per response and uses the request logger after `preHandler`', async () => {
    expect({
      handled: await request('acme', 'localhost:3000'),
      'unknown tenant': await request('unknown', 'localhost:3000'),
      'refused by the loopback Host check': await request('acme', 'evil.example:3000'),
    }).toEqual({
      handled: {
        status: 200,
        lines: [
          {
            [ATTR_NOEMATA_TENANT_ID]: 'acme',
            [ATTR_NOEMATA_NAMESPACE_ID]: 'main',
            message: 'GET /t/acme/n/main/ping 200',
          },
        ],
        errors: [],
      },
      'unknown tenant': {
        status: 404,
        lines: [{ message: 'GET /t/unknown/n/main/ping 404' }],
        errors: [],
      },
      'refused by the loopback Host check': {
        status: 403,
        lines: [{ message: 'GET /t/acme/n/main/ping 403' }],
        errors: [],
      },
    });
  });
});
