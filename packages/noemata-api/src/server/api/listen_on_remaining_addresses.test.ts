import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { connect, createSecureServer, type Http2SecureServer } from 'node:http2';
import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from '../testing/self_signed_certificate.ts';
import {
  listenOnRemainingAddresses,
  type UnboundAddress,
} from './listen_on_remaining_addresses.ts';

const loopback = [...new Set((await lookup('localhost', { all: true })).map((a) => a.address))];
const [first, second] = loopback;

/** Starts an HTTP/2 server on `first`, as `listen` does for `localhost`. */
async function serveOnFirstAddress(): Promise<{ server: Http2SecureServer; port: number }> {
  const server = createSecureServer({ ...createSelfSignedCertificate(), allowHTTP1: true });
  server.on('request', (request, response) => {
    response.end(`served ${request.socket.localAddress}`);
  });
  server.listen({ host: first, port: 0 });
  await once(server, 'listening');
  return { server, port: (server.address() as AddressInfo).port };
}

/** The response body of `GET /` over HTTP/2 from `address`. */
async function get(address: string, port: number): Promise<string> {
  const host = address.includes(':') ? `[${address}]` : address;
  const session = connect(`https://${host}:${port}`, { rejectUnauthorized: false });
  try {
    await once(session, 'connect');
    const stream = session.request({ ':path': '/' });
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      body += chunk;
    });
    stream.end();
    await once(stream, 'end');
    return body;
  } finally {
    session.destroy();
  }
}

describe.skipIf(second === undefined)('listenOnRemainingAddresses', () => {
  it('serves the other loopback address through the same HTTP/2 server', async () => {
    const { server, port } = await serveOnFirstAddress();
    const errors: UnboundAddress[] = [];
    try {
      await expect(get(second!, port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
      const listeners = await listenOnRemainingAddresses({
        server,
        host: 'localhost',
        port,
        listening: [first!],
        onError: (unbound) => errors.push(unbound),
        signal: new AbortController().signal,
      });
      expect({ bound: listeners.bound, unbound: listeners.unbound, errors }).toEqual({
        bound: loopback.slice(1),
        unbound: [],
        errors: [],
      });
      expect(await Promise.all(loopback.map((address) => get(address, port)))).toEqual(
        loopback.map((address) => `served ${address}`),
      );
      await listeners.close();
      await expect(get(second!, port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
      expect(await get(first!, port)).toBe(`served ${first}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('reports an address another process holds and serves the rest', async () => {
    const { server, port } = await serveOnFirstAddress();
    const holder = createServer();
    holder.listen({ host: second, port });
    await once(holder, 'listening');
    try {
      const listeners = await listenOnRemainingAddresses({
        server,
        host: 'localhost',
        port,
        listening: [first!],
        onError: () => {},
        signal: new AbortController().signal,
      });
      expect({
        bound: listeners.bound,
        unbound: listeners.unbound.map(({ address, error }) => ({
          address,
          code: (error as NodeJS.ErrnoException).code,
        })),
      }).toEqual({
        bound: loopback.slice(2),
        unbound: [{ address: second, code: 'EADDRINUSE' }],
      });
    } finally {
      await Promise.all([
        new Promise((resolve) => server.close(resolve)),
        new Promise((resolve) => holder.close(resolve)),
      ]);
    }
  });

  it('stops listening when the server closes', async () => {
    const { server, port } = await serveOnFirstAddress();
    await listenOnRemainingAddresses({
      server,
      host: 'localhost',
      port,
      listening: [first!],
      onError: () => {},
      signal: new AbortController().signal,
    });
    await new Promise((resolve) => server.close(resolve));
    await expect(get(second!, port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
