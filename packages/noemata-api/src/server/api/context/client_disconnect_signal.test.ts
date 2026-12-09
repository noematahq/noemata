import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect, constants, createSecureServer } from 'node:http2';
import { connect as connectTCP, type AddressInfo, type Server } from 'node:net';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from '../../testing/self_signed_certificate.ts';
import type { TLSCertificate } from '../../tls.ts';
import { clientDisconnectSignal } from './client_disconnect_signal.ts';

type Ending = 'disconnect' | 'complete';

type SignalRequest = Parameters<typeof clientDisconnectSignal>[0];
type SignalResponse = Parameters<typeof clientDisconnectSignal>[1];

/** The request members the handler uses, which HTTP/1.1 and HTTP/2 requests share. */
interface RawRequest extends SignalRequest {
  resume(): unknown;
  on(event: 'end', listener: () => void): unknown;
}

/** The response members the handler uses, which HTTP/1.1 and HTTP/2 responses share. */
interface RawResponse extends SignalResponse {
  writeHead(statusCode: number): unknown;
  write(chunk: string): unknown;
  end(): unknown;
}

type Handler = (request: RawRequest, response: RawResponse) => void;

interface Protocol {
  /**
   * Serves one POST request with `handler`. With `complete`, the client reads
   * the whole response. With `disconnect`, the client disconnects once the
   * response headers arrive. Resolves once the server's response has closed.
   */
  serveOnce(handler: Handler, ending: Ending): Promise<void>;
}

let tls: TLSCertificate;

beforeAll(() => {
  tls = createSelfSignedCertificate();
});

/**
 * Wraps `handler` so that `closed` resolves when the server's response closes.
 * A protocol waits for it before closing connections itself, so the test
 * observes the `close` that the client caused.
 */
function observeClose(handler: Handler): { handler: Handler; closed: Promise<void> } {
  const closed = Promise.withResolvers<void>();
  return {
    handler: (request, response) => {
      response.once('close', () => closed.resolve());
      handler(request, response);
    },
    closed: closed.promise,
  };
}

const HTTP1: Protocol = {
  async serveOnce(handler, ending) {
    const observed = observeClose(handler);
    const server = createServer(observed.handler);
    const port = await listen(server);
    try {
      const controller = new AbortController();
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        method: 'POST',
        body: 'SELECT 1',
        signal: controller.signal,
      });
      if (ending === 'complete') {
        await response.text();
      } else {
        controller.abort();
      }
      await observed.closed;
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
};

const HTTP2: Protocol = {
  async serveOnce(handler, ending) {
    const observed = observeClose(handler);
    const server = createSecureServer(tls, observed.handler);
    const port = await listen(server);
    const session = connect(`https://127.0.0.1:${port}`, { rejectUnauthorized: false });
    try {
      const stream = session.request({ ':method': 'POST', ':path': '/' });
      stream.end('SELECT 1');
      stream.on('response', () => {
        if (ending === 'disconnect') {
          stream.close(constants.NGHTTP2_CANCEL);
        }
      });
      stream.resume();
      await observed.closed;
    } finally {
      session.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  },
};

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/**
 * Whether the signal had aborted when the response closed. The handler reads
 * the whole request body first. Over HTTP/1.1, the request then emits its own
 * `close` while the client is still connected.
 */
async function abortedAtClose(protocol: Protocol, ending: Ending): Promise<boolean> {
  let aborted!: Promise<boolean>;
  await protocol.serveOnce((request, response) => {
    const signal = clientDisconnectSignal(request, response);
    aborted = new Promise((resolve) => response.once('close', () => resolve(signal.aborted)));
    request.resume();
    request.on('end', () => {
      response.writeHead(200);
      response.write('first chunk');
      if (ending === 'complete') {
        response.end();
      }
    });
  }, ending);
  return aborted;
}

describe.each([
  ['HTTP/1.1', HTTP1],
  ['HTTP/2', HTTP2],
])('clientDisconnectSignal over %s', (_name, protocol) => {
  it('aborts when the client disconnects before the response ends', async () => {
    expect(await abortedAtClose(protocol, 'disconnect')).toBe(true);
  });

  it('stays unaborted when the response completes', async () => {
    expect(await abortedAtClose(protocol, 'complete')).toBe(false);
  });
});

describe('clientDisconnectSignal with HTTP/1.1 pipelining', () => {
  it('aborts a response that waits behind another when the connection closes', async () => {
    const signals: AbortSignal[] = [];
    const bothReceived = Promise.withResolvers<void>();
    // Neither response ends, so the second waits behind the first without a socket.
    const server = createServer((request, response) => {
      signals.push(clientDisconnectSignal(request, response));
      if (signals.length === 2) {
        bothReceived.resolve();
      }
    });
    const port = await listen(server);
    const connection = connectTCP(port, '127.0.0.1');
    try {
      const post = 'POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n';
      connection.write(post + post);
      await bothReceived.promise;
      connection.destroy();

      await Promise.all(
        signals.map((signal) => (signal.aborted ? undefined : once(signal, 'abort'))),
      );
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
