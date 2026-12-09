import { afterEach, expect, it, vi } from 'vitest';
import {
  cloudPrometheusEndpoint,
  findCloudService,
  isClickHouseCloudHost,
} from './cloud_service.ts';

const HOST = 'abc.europe-west4.gcp.clickhouse.cloud';
const API_KEY = { username: 'key', password: 'secret' };
const lifetime = new AbortController();

/** Answers the Cloud API paths in `responses` and records the requested paths. */
function stubCloudAPI(responses: Record<string, { status: number; result: unknown }>): string[] {
  const requested: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url).pathname.replace('/v1', '');
      requested.push(path);
      const response = responses[path] ?? { status: 404, result: null };
      return new Response(JSON.stringify({ result: response.result }), {
        status: response.status,
      });
    }),
  );
  return requested;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('finds the service with an endpoint on the host, with its native port', async () => {
  stubCloudAPI({
    '/organizations': { status: 200, result: [{ id: 'org-1' }, { id: 'org-2' }] },
    '/organizations/org-1/services': { status: 200, result: [{ id: 'other', endpoints: [] }] },
    '/organizations/org-2/services': {
      status: 200,
      result: [
        {
          id: 'svc',
          endpoints: [
            { protocol: 'nativesecure', host: HOST, port: 9440 },
            { protocol: 'https', host: HOST, port: 8443 },
          ],
        },
      ],
    },
  });
  const service = await findCloudService(HOST, API_KEY, lifetime.signal);
  expect(service).toEqual({ organizationId: 'org-2', serviceId: 'svc', nativePort: 9440 });
  expect(cloudPrometheusEndpoint(service!)).toBe(
    'https://api.clickhouse.cloud/v1/organizations/org-2/services/svc/prometheus?filtered_metrics=true',
  );
});

it('returns null when no service has an endpoint on the host', async () => {
  stubCloudAPI({
    '/organizations': { status: 200, result: [{ id: 'org-1' }] },
    '/organizations/org-1/services': { status: 200, result: [] },
  });
  expect(await findCloudService(HOST, API_KEY, lifetime.signal)).toBeNull();
});

it('reports a refused request', async () => {
  stubCloudAPI({ '/organizations': { status: 401, result: null } });
  await expect(findCloudService(HOST, API_KEY, lifetime.signal)).rejects.toThrow(
    /answered \/organizations with HTTP 401/,
  );
});

it('recognizes ClickHouse Cloud host names', () => {
  expect(isClickHouseCloudHost(HOST)).toBe(true);
  expect(isClickHouseCloudHost('clickhouse.example.com')).toBe(false);
});
