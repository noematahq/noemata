import { afterEach, describe, expect, it, vi } from 'vitest';
import { HTTPClient } from './http_client.ts';

/** The status the stubbed server answers each path with. */
const STATUSES: Record<string, number> = {
  '/internal/working_directory/layers/list': 401,
  '/internal/db/clickhouse/_proxy': 401,
  '/internal/auth/login': 401,
  '/internal/deployment/status': 403,
  '/internal/auth/context': 200,
};

const url = (path: string) => `${window.location.origin}${path}`;

describe('HTTPClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a 401 to any request but a sign-in, through ky and through its fetch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const status = STATUSES[new URL(request.url).pathname] ?? 404;
        return new Response(status === 200 ? '{}' : null, { status });
      }),
    );
    const http = new HTTPClient();
    const reported = vi.fn();
    const unsubscribe = http.onUnauthorized(reported);

    const statuses = [
      (
        await http.ky.post(url('/internal/working_directory/layers/list'), {
          throwHttpErrors: false,
        })
      ).status,
      (await http.fetch(url('/internal/db/clickhouse/_proxy?query_id=1'), { method: 'POST' }))
        .status,
      (await http.fetch(url('/internal/auth/login'), { method: 'POST' })).status,
      (await http.fetch(url('/internal/deployment/status'))).status,
      (await http.fetch(url('/internal/auth/context'))).status,
    ];
    expect({ statuses, reported: reported.mock.calls.length }).toEqual({
      statuses: [401, 401, 401, 403, 200],
      reported: 2,
    });

    unsubscribe();
    await http.fetch(url('/internal/working_directory/layers/list'));
    expect(reported).toHaveBeenCalledTimes(2);
  });
});
