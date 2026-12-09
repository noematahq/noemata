// @vitest-environment happy-dom
import ky from 'ky';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { APISpec } from '@noemata/specs/api/api.ts';
import { createClient } from './create_client.ts';

describe('createClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends a JSON body only when the request has one, so a bodyless POST has no content type', async () => {
    const sent: { path: string; contentType: string | null; body: string }[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push({
        path: new URL(request.url).pathname,
        contentType: request.headers.get('content-type'),
        body: await request.text(),
      });
      return new Response('{"acknowledged":true}', {
        headers: { 'content-type': 'application/json' },
      });
    });
    const client = createClient<APISpec>(ky.create());

    await client.post('/internal/auth/logout');
    await client.post('/internal/auth/login', {
      json: { basic: { username: 'alice', password: 'secret' } },
    });

    expect(sent).toEqual([
      { path: '/internal/auth/logout', contentType: null, body: '' },
      {
        path: '/internal/auth/login',
        contentType: 'application/json',
        body: '{"basic":{"username":"alice","password":"secret"}}',
      },
    ]);
  });

  it('returns the events of an event-stream response as they arrive', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          'data: {"changed":{"paths":["a.md"]}}\n\n: ping\n\ndata: {"ready":{"head":null}}\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const client = createClient<APISpec>(ky.create());

    const { data } = await client.get('/internal/working_directory/changes');
    const events = [];
    for await (const event of data) {
      events.push(event);
    }
    expect(events).toEqual([{ changed: { paths: ['a.md'] } }, { ready: { head: null } }]);
  });

  it('rejects a success whose content type the API does not answer with, such as a proxy page', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('<html>Sign in to the proxy</html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    );
    const client = createClient<APISpec>(ky.create());

    const error = await client
      .get('/internal/working_directory/changes')
      .catch((error: unknown) => error);
    expect(error).toMatchObject({
      code: 'unexpected_content_type',
      statusCode: 200,
      message:
        '/internal/working_directory/changes answered 200 with text/html; charset=utf-8, which is not a response of the API',
    });
  });
});
