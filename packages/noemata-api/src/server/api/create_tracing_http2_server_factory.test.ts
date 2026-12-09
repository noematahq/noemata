import { connect, constants } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from '../testing/self_signed_certificate.ts';
import type { TLSCertificate } from '../tls.ts';
import { createTracingHTTP2ServerFactory } from './create_tracing_http2_server_factory.ts';

/** More resets than Node's default burst of 1000, the count a dev page reload sends. */
const RESET_COUNT = 1200;

describe('createTracingHTTP2ServerFactory', () => {
  let tls: TLSCertificate;

  beforeAll(() => {
    tls = createSelfSignedCertificate();
  });

  /**
   * Cancels streams once their response headers arrive, as Chrome does after a
   * `304`, and returns the server's GOAWAY code, or `null` if none was sent.
   */
  async function goAwayCodeAfterResets(dev: boolean): Promise<number | null> {
    // Responses stay open, so each cancel reaches the server as a reset.
    const server = createTracingHTTP2ServerFactory({ tls, dev })((_req, res) => {
      res.writeHead(200);
      res.write('x');
    }, {});
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const client = connect(`https://127.0.0.1:${port}`, { rejectUnauthorized: false });
    client.on('error', () => {});
    let goAwayCode: number | null = null;
    client.on('goaway', (code) => {
      goAwayCode = code;
    });
    const resetOnce = () =>
      new Promise<void>((resolve) => {
        const stream = client.request({ ':path': '/' });
        stream.on('response', () => stream.close(constants.NGHTTP2_CANCEL));
        stream.on('error', () => {});
        stream.on('close', () => resolve());
      });
    try {
      for (let sent = 0; sent < RESET_COUNT && goAwayCode === null; sent++) {
        await resetOnce();
      }
    } finally {
      client.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
    return goAwayCode;
  }

  it('ends the session once the stream resets exceed the default burst of 1000', async () => {
    expect(await goAwayCodeAfterResets(false)).toBe(constants.NGHTTP2_INTERNAL_ERROR);
  });

  it('keeps the session open under the same resets in dev', async () => {
    expect(await goAwayCodeAfterResets(true)).toBeNull();
  });
});
