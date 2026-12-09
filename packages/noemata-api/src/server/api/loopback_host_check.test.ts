import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import type { ServerTLSConfig } from '@noemata/app-config/config/api/server_config.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';
import { isLoopbackRequest, requiresLoopbackHost } from './loopback_host_check.ts';

it('enables the check for single-tenant loopback servers without an external TLS proxy', () => {
  const requires = (hostname: string, tls: ServerTLSConfig, multiTenant: boolean) =>
    requiresLoopbackHost({
      api: {
        ...testAppSingleTenantConfig.api,
        server: { ...testAppSingleTenantConfig.api.server, hostname, tls },
      },
      multi_tenancy: multiTenant
        ? { enabled: true, defaults: testAppSingleTenantConfig.api }
        : { enabled: false },
    });
  expect({
    localhost: requires('localhost', 'none', false),
    '127.0.0.1': requires('127.0.0.1', 'none', false),
    '::1': requires('::1', 'none', false),
    'localhost with TLS file': requires(
      'localhost',
      { file: { cert_path: 'c', key_path: 'k' } },
      false,
    ),
    'localhost behind a TLS proxy': requires('localhost', 'external', false),
    'localhost, multi-tenant': requires('localhost', 'none', true),
    '0.0.0.0': requires('0.0.0.0', 'none', false),
    'a name': requires('noemata.internal', 'none', false),
  }).toEqual({
    localhost: true,
    '127.0.0.1': true,
    '::1': true,
    'localhost with TLS file': true,
    'localhost behind a TLS proxy': false,
    'localhost, multi-tenant': false,
    '0.0.0.0': false,
    'a name': false,
  });
});

it('accepts loopback Host and Origin headers, or a missing Origin', () => {
  const accepts = (headers: Record<string, string>) => isLoopbackRequest(headers);
  expect({
    'localhost:3210': accepts({ host: 'localhost:3210' }),
    '127.0.0.1:3210': accepts({ host: '127.0.0.1:3210' }),
    '[::1]:3210': accepts({ host: '[::1]:3210' }),
    'HTTP/2 :authority': accepts({ ':authority': 'localhost:3210' }),
    'same-origin page': accepts({ host: 'localhost:3210', origin: 'http://localhost:3210' }),
    'page on another loopback port': accepts({
      host: 'localhost:3210',
      origin: 'http://127.0.0.1:6006',
    }),
    'rebound domain': accepts({ host: 'evil.example:3210', origin: 'http://evil.example:3210' }),
    'loopback-looking domain': accepts({ host: 'localhost.evil.example:3210' }),
    'cross-site page': accepts({ host: 'localhost:3210', origin: 'https://evil.example' }),
    'opaque origin': accepts({ host: 'localhost:3210', origin: 'null' }),
    'no Host': accepts({}),
    'malformed Host': accepts({ host: 'local host' }),
  }).toEqual({
    'localhost:3210': true,
    '127.0.0.1:3210': true,
    '[::1]:3210': true,
    'HTTP/2 :authority': true,
    'same-origin page': true,
    'page on another loopback port': true,
    'rebound domain': false,
    'loopback-looking domain': false,
    'cross-site page': false,
    'opaque origin': false,
    'no Host': false,
    'malformed Host': false,
  });
});

describe('createAPIServer loopback Host check', () => {
  let clickhouse: StubClickHouse;
  const servers: TestAPIServer[] = [];

  beforeAll(async () => {
    clickhouse = await startStubClickHouse();
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => server.dispose()));
    await clickhouse.close();
  });

  /** Starts a server with no authentication on `hostname`. */
  async function start(hostname: string) {
    const server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      config: {
        api: {
          ...testAppSingleTenantConfig.api,
          server: { ...testAppSingleTenantConfig.api.server, hostname, port: 3000 },
          authentication: 'none',
        },
        db: { clickhouse: { hosts: clickhouse.url, instance_identity: TEST_INSTANCE_IDENTITY } },
      },
    });
    servers.push(server);
    return async (headers: Record<string, string>) =>
      (await server.app.inject({ method: 'GET', url: '/internal/auth/current_user', headers }))
        .statusCode;
  }

  it('refuses a rebound or cross-site request to a server on localhost', async () => {
    const status = await start('localhost');
    expect({
      loopback: await status({ host: 'localhost:3000' }),
      'same-origin page': await status({
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      }),
      'rebound domain': await status({ host: 'evil.example:3000' }),
      'cross-site page': await status({ host: 'localhost:3000', origin: 'https://evil.example' }),
      'forwarded host': await status({
        host: 'evil.example:3000',
        'x-forwarded-host': 'localhost:3000',
      }),
    }).toEqual({
      loopback: 200,
      'same-origin page': 200,
      'rebound domain': 403,
      'cross-site page': 403,
      'forwarded host': 403,
    });
  });

  it('accepts any Host on a server that listens on all interfaces', async () => {
    const status = await start('0.0.0.0');
    expect(await status({ host: 'noemata.example:3000' })).toBe(200);
  });
});
