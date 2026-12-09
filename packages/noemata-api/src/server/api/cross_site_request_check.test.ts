import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';
import { isCrossSiteRequest } from './cross_site_request_check.ts';

it('rejects `cross-site` and `same-site` requests', () => {
  expect({
    'cross-site': isCrossSiteRequest({ 'sec-fetch-site': 'cross-site' }),
    'same-site': isCrossSiteRequest({ 'sec-fetch-site': 'same-site' }),
    'same-origin': isCrossSiteRequest({ 'sec-fetch-site': 'same-origin' }),
    none: isCrossSiteRequest({ 'sec-fetch-site': 'none' }),
    'no header': isCrossSiteRequest({}),
  }).toEqual({
    'cross-site': true,
    'same-site': true,
    'same-origin': false,
    none: false,
    'no header': false,
  });
});

describe('createAPIServer cross-site request check', () => {
  let clickhouse: StubClickHouse;
  let server: TestAPIServer;

  beforeAll(async () => {
    clickhouse = await startStubClickHouse();
    server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      config: {
        api: {
          ...testAppSingleTenantConfig.api,
          server: { ...testAppSingleTenantConfig.api.server, port: 3000 },
          authentication: 'none',
        },
        db: { clickhouse: { hosts: clickhouse.url, instance_identity: TEST_INSTANCE_IDENTITY } },
      },
    });
  });

  afterAll(async () => {
    await server.dispose();
    await clickhouse.close();
  });

  /** Returns whether the server responds with 403 for each `Sec-Fetch-Site` value. */
  async function refusals(method: 'GET' | 'POST', url: string) {
    const refused = async (site: string | null) => {
      const response = await server.app.inject({
        method,
        url,
        headers: { host: 'localhost:3000', ...(site === null ? {} : { 'sec-fetch-site': site }) },
      });
      return response.statusCode === 403;
    };
    const [crossSite, sameSite, sameOrigin, none, noHeader] = await Promise.all([
      refused('cross-site'),
      refused('same-site'),
      refused('same-origin'),
      refused('none'),
      refused(null),
    ]);
    return { crossSite, sameSite, sameOrigin, none, noHeader };
  }

  it('rejects cross-site requests on routes that do not accept them', async () => {
    const refusesOtherSites = {
      crossSite: true,
      sameSite: true,
      sameOrigin: false,
      none: false,
      noHeader: false,
    };
    expect({
      currentUser: await refusals('GET', '/internal/auth/current_user'),
      proxyGet: await refusals('GET', '/internal/db/clickhouse/_proxy?query=SELECT%201'),
      proxyPost: await refusals('POST', '/internal/db/clickhouse/_proxy?query=SELECT%201'),
      logout: await refusals('POST', '/internal/auth/logout'),
    }).toEqual({
      currentUser: refusesOtherSites,
      proxyGet: refusesOtherSites,
      proxyPost: refusesOtherSites,
      logout: refusesOtherSites,
    });
  });
});
