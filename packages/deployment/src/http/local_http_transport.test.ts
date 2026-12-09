import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { prepareHTTPRequest } from '@noemata/frames/shared/effects/http_request.ts';
import { executeHTTPRequest } from '@noemata/frames/shared/effects/execute_http_request.ts';
import { createHTTPTransport } from './create_http_transport.ts';

it.each(['127.0.0.1', '::1', 'localhost'])(
  'executes an opted-in request over a real loopback socket (%s)',
  async (host) => {
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ authorization: request.headers.authorization }));
    });
    const lifetime = new AbortController();
    try {
      server.listen(0, host);
      await once(server, 'listening');
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Expected TCP server address');
      }
      const url = `http://${host === '::1' ? '[::1]' : host}:${address.port}/action`;
      const request = prepareHTTPRequest(
        { url, headers: { authorization: 'Bearer test' } },
        url,
        ['Bearer test'],
        null,
      );
      const transport = createHTTPTransport({ allowed_hosts: [], allow_localhost: true })!;
      const table = await executeHTTPRequest(transport, request, 1000, lifetime.signal);
      expect(table.toRecords()[0].body).toEqual({ authorization: 'Bearer test' });
    } finally {
      lifetime.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.each([undefined, false])(
  'denies local traffic without the explicit grant (%s)',
  async (allow_localhost) => {
    const lifetime = new AbortController();
    try {
      const url = 'http://localhost:12345';
      const request = prepareHTTPRequest({ url }, url, [], null);
      const transport = createHTTPTransport({ allowed_hosts: ['localhost'], allow_localhost })!;
      await expect(transport(request, lifetime.signal)).rejects.toMatchObject({ reason: 'host' });
    } finally {
      lifetime.abort();
    }
  },
);

it.each([
  'http://example.com',
  'http://localhost.evil.test',
  'http://127.0.0.1.evil.test',
  'http://10.0.0.1',
  'https://192.168.1.1',
  'http://[::ffff:127.0.0.1]',
  'ftp://localhost',
  'http://user:password@localhost',
  'http://localhost/#fragment',
])('does not extend the localhost grant to %s', async (url) => {
  const lifetime = new AbortController();
  try {
    const transport = createHTTPTransport({ allowed_hosts: [], allow_localhost: true })!;
    await expect(
      transport(
        {
          url,
          method: 'GET',
          headers: new Headers(),
          body: null,
          redirect: 'error',
          credentials: 'omit',
        },
        lifetime.signal,
      ),
    ).rejects.toMatchObject({ reason: 'host' });
  } finally {
    lifetime.abort();
  }
});
