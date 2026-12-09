import { expect, it } from 'vitest';
import { authorizeRequests } from './authorize_requests.ts';
import type { CDPSession } from './cdp_session.ts';

it('pauses only the requests to the origin of the page, and continues each with the Basic header added', async () => {
  const sent: [string, unknown][] = [];
  const listeners = new Map<string, (params: unknown) => void>();
  const session: Pick<CDPSession, 'on' | 'send'> = {
    on: (method, listener) => {
      listeners.set(method, listener);
    },
    send: async <T>(method: string, params: Record<string, unknown>) => {
      sent.push([method, params]);
      return {} as T;
    },
  };

  await authorizeRequests(session, {
    url: 'https://noemata.test:3210/render/@frames/demo?from=now-1h',
    auth: { username: 'jane', password: 'secret' },
    signal: new AbortController().signal,
  });
  listeners.get('Fetch.requestPaused')?.({
    requestId: 'request-1',
    request: { headers: { Accept: 'application/json' } },
  });

  expect(sent).toEqual([
    ['Fetch.enable', { patterns: [{ urlPattern: 'https://noemata.test:3210/*' }] }],
    [
      'Fetch.continueRequest',
      {
        requestId: 'request-1',
        headers: [
          { name: 'Accept', value: 'application/json' },
          {
            name: 'Authorization',
            value: `Basic ${Buffer.from('jane:secret').toString('base64')}`,
          },
        ],
      },
    ],
  ]);
});
