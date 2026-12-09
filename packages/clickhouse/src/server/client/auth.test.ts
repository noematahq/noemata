import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createClient, ClickHouseLogLevel } from '@clickhouse/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ClickHouseClientAuth } from './auth.ts';

let respond: (response: ServerResponse) => void;
const server = createServer((_request, response) => respond(response));
let client: ReturnType<typeof createClient>;
let auth: ClickHouseClientAuth;
let lifetime: AbortController;

beforeEach(async () => {
  lifetime = new AbortController();
  respond = (response) => response.end('1\n');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP listener');
  }
  client = createClient({
    url: `http://127.0.0.1:${address.port}`,
    log: { level: ClickHouseLogLevel.OFF },
  });
  auth = new ClickHouseClientAuth(client);
});

afterEach(async () => {
  lifetime.abort();
  await client.close();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

it.each([
  ['516', 'AUTHENTICATION_FAILED', 'invalid_credentials'],
  ['497', 'NOT_ENOUGH_PRIVILEGES', 'forbidden'],
  ['81', 'UNKNOWN_DATABASE', 'db_unavailable'],
])('classifies database error %s and retains its cause', async (code, type, expected) => {
  respond = (response) => {
    response.statusCode = 403;
    response.end(`Code: ${code}. DB::Exception: rejected. (${type})`);
  };
  await expect(auth.validate(lifetime.signal)).rejects.toMatchObject({
    name: 'DBAuthValidationError',
    code: expected,
    cause: { code },
  });
});

it('accepts a valid scalar and rejects an unrelated HTTP response', async () => {
  await expect(auth.validate(lifetime.signal)).resolves.toBeUndefined();
  respond = (response) => response.end('<html>login</html>');
  await expect(auth.validate(lifetime.signal)).rejects.toMatchObject({ code: 'db_unavailable' });
});

it('preserves the abort reason before starting validation', async () => {
  const reason = new Error('request ended');
  lifetime.abort(reason);
  await expect(auth.validate(lifetime.signal)).rejects.toBe(reason);
});

it('cancels an in-flight request without classifying cancellation as a database failure', async () => {
  const received = Promise.withResolvers<void>();
  respond = () => received.resolve();
  const pending = auth.validate(lifetime.signal);
  const reason = new Error('request ended');
  const rejected = expect(pending).rejects.toBe(reason);
  await received.promise;
  lifetime.abort(reason);
  await rejected;
});
