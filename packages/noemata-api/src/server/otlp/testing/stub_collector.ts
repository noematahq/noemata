import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One OTLP export as it arrived at the collector. */
interface CapturedExport {
  url: string;
  contentType?: string;
  contentEncoding?: string;
  cookie?: string;
  body: Buffer;
}

export interface StubCollector {
  /** Base URL to point the proxy at. */
  url: string;
  exports: CapturedExport[];
  close: () => Promise<void>;
}

/**
 * A stand-in for the collector's OTLP/HTTP receiver, recording exactly what
 * reached it. Real, over loopback on an ephemeral port, rather than a `fetch`
 * stub — so assertions cover the bytes actually put on the wire.
 *
 * `respond` overrides the default success reply, to simulate a collector that
 * rejects or partially accepts an export.
 */
export function startStubCollector(
  respond?: (res: ServerResponse) => void,
): Promise<StubCollector> {
  const exports: CapturedExport[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      exports.push({
        url: req.url ?? '',
        contentType: req.headers['content-type'],
        contentEncoding: req.headers['content-encoding'],
        cookie: req.headers.cookie,
        body: Buffer.concat(chunks),
      });
      if (respond) {
        respond(res);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ partialSuccess: {} }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        exports,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}
