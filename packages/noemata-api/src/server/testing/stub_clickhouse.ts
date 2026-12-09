import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface HeldQuery {
  /** Resolves once the query reaches ClickHouse. */
  received: Promise<void>;
  /** Resolves once the connection that sent the query closes. */
  abandoned: Promise<void>;
}

/** A query that reached the stub. */
export interface StubClickHouseRequest {
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

/** The ClickHouse user of a query: the proxy's `X-ClickHouse-User` header, or the driver's Basic header. */
export function stubClickHouseUser(request: StubClickHouseRequest): string {
  const header = request.headers['x-clickhouse-user'];
  if (typeof header === 'string') {
    return header;
  }
  const authorization = request.headers.authorization;
  if (authorization?.startsWith('Basic ')) {
    return Buffer.from(authorization.slice(6), 'base64').toString().split(':')[0]!;
  }
  return 'default';
}

/** The SQL of a query: its `query` parameter followed by its body. */
export function stubClickHouseStatement(request: StubClickHouseRequest): string {
  const query = new URL(request.url, 'http://clickhouse').searchParams.get('query') ?? '';
  return `${query}${request.body.toString()}`;
}

export interface StubClickHouse {
  url: string;
  requests: StubClickHouseRequest[];
  /** Leaves the next query unanswered, as ClickHouse does while a query runs. */
  holdNextQuery: () => HeldQuery;
  close: () => Promise<void>;
}

/**
 * Starts an HTTP server on loopback that answers like ClickHouse's HTTP
 * interface and records each query that reaches it. The authentication SELECT
 * gets a scalar; other queries get an empty JSON result unless {@link StubClickHouse.holdNextQuery} holds it, or
 * `rejectedUsers` names its user. A query of a rejected user gets the answer
 * ClickHouse gives for a wrong password.
 *
 * `/ping` is answered but not recorded: a channel probes it on open to size its
 * socket pool, and that probe is not a query anyone sent.
 */
export function startStubClickHouse(
  options: { rejectedUsers?: readonly string[] } = {},
): Promise<StubClickHouse> {
  const rejectedUsers = options.rejectedUsers ?? [];
  const requests: StubClickHouse['requests'] = [];
  let hold: { received: () => void; abandoned: () => void } | null = null;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/ping') {
        res.writeHead(200, { 'keep-alive': 'timeout=30, max=9999' });
        res.end('Ok.\n');
        return;
      }
      const request = { url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) };
      requests.push(request);
      const user = stubClickHouseUser(request);
      if (rejectedUsers.includes(user)) {
        res.writeHead(403, { 'x-clickhouse-exception-code': '516' });
        res.end(
          `Code: 516. DB::Exception: ${user}: Authentication failed: password is incorrect, or there is no user with such name. (AUTHENTICATION_FAILED)`,
        );
        return;
      }
      if (hold !== null) {
        const { received, abandoned } = hold;
        hold = null;
        res.once('close', abandoned);
        received();
        return;
      }
      if (/^SELECT 1\s+FORMAT TabSeparated\s*$/.test(stubClickHouseStatement(request))) {
        res.end('1\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"data":[]}');
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        holdNextQuery: () => {
          const received = Promise.withResolvers<void>();
          const abandoned = Promise.withResolvers<void>();
          hold = { received: received.resolve, abandoned: abandoned.resolve };
          return { received: received.promise, abandoned: abandoned.promise };
        },
        close: () =>
          new Promise((done) => {
            // A held query's connection is still open when a test fails.
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
