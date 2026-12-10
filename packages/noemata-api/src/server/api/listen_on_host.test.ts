import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { connect, createSecureServer } from 'node:http2';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from '../testing/self_signed_certificate.ts';
import { listenOnHost } from './listen_on_host.ts';
import type { UnboundAddress } from './listen_on_remaining_addresses.ts';

const loopback = [...new Set((await lookup('localhost', { all: true })).map((a) => a.address))];
const [first, second] = loopback;

/** A port that no server listens on at `first`. */
async function freePort(): Promise<number> {
  const holder = createServer();
  holder.listen({ host: first, port: 0 });
  await once(holder, 'listening');
  const { port } = holder.address() as AddressInfo;
  await new Promise((resolve) => holder.close(resolve));
  return port;
}

describe.skipIf(second === undefined)('listenOnHost', () => {
  it('runs the close hooks after a request on another address of localhost has ended', async () => {
    const certificate = createSelfSignedCertificate();
    // Fastify binds one address for a server that a `serverFactory` built.
    const root = Fastify({
      http2: true,
      https: certificate,
      serverFactory: (handler) => createSecureServer({ ...certificate, allowHTTP1: true }, handler),
    });
    const events: string[] = [];
    const received = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    root.get('/', async () => {
      received.resolve();
      await answer.promise;
      events.push('response');
      return 'served';
    });
    root.addHook('onClose', async () => {
      events.push('onClose');
    });
    const port = await freePort();
    const unbound: UnboundAddress[] = [];
    await listenOnHost(root, {
      host: 'localhost',
      port,
      onUnbound: (address) => unbound.push(address),
      signal: new AbortController().signal,
    });
    expect(unbound).toEqual([]);

    const host = second!.includes(':') ? `[${second}]` : second;
    const session = connect(`https://${host}:${port}`, { rejectUnauthorized: false });
    try {
      const stream = session.request({ ':path': '/' });
      stream.resume();
      stream.end();
      await received.promise;
      const closed = root.close().then(() => events.push('closed'));
      // Without the wait for the other address, Fastify closes within this time.
      await delay(50);
      expect(events).toEqual([]);
      answer.resolve();
      await closed;
      expect(events).toEqual(['response', 'onClose', 'closed']);
    } finally {
      session.destroy();
    }
  });
});
