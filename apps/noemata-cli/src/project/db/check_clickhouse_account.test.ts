import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterAll, beforeAll, afterEach, beforeEach, expect, it } from 'vitest';
import {
  startStubClickHouse,
  type StubClickHouse,
} from '@noemata/noemata-api/testing/stub_clickhouse.ts';
import {
  assertClickHouseAccountAccepted,
  checkClickHouseAccount,
} from './check_clickhouse_account.ts';
import { ProjectDBUnavailableError } from './project_db_errors.ts';
import { FileStoreAuthError } from './project_file_store_errors.ts';

let clickhouse: StubClickHouse;
let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
});

beforeAll(async () => {
  // The stub rejects `mallory` as ClickHouse rejects a wrong password.
  clickhouse = await startStubClickHouse({ rejectedUsers: ['mallory'] });
});

afterAll(async () => {
  await clickhouse.close();
});

it('reports accepted credentials, rejected credentials, and an unreachable ClickHouse', async () => {
  const check = (hosts: string, username: string) =>
    checkClickHouseAccount(
      { clickhouse: { external: { hosts } } },
      0,
      { username, password: 'secret' },
      lifetime.signal,
    );
  expect({
    accepted: await check(clickhouse.url, 'jane'),
    rejected: await check(clickhouse.url, 'mallory'),
    unreachable: await check('http://127.0.0.1:1', 'jane'),
  }).toEqual({
    accepted: { accepted: {} },
    rejected: { rejected: { message: expect.stringContaining('mallory: Authentication failed') } },
    unreachable: { unreachable: { reason: expect.stringContaining('ECONNREFUSED') } },
  });
});

it('throws for an account that ClickHouse rejects or cannot check', async () => {
  const outcome = async (hosts: string, username: string) => {
    try {
      await assertClickHouseAccountAccepted(
        { clickhouse: { external: { hosts } } },
        0,
        { username, password: 'secret' },
        lifetime.signal,
      );
      return 'accepted';
    } catch (error) {
      if (FileStoreAuthError.is(error)) {
        return `auth: ${error.reason}`;
      }
      if (ProjectDBUnavailableError.is(error)) {
        return 'unavailable';
      }
      throw error;
    }
  };
  expect({
    accepted: await outcome(clickhouse.url, 'jane'),
    rejected: await outcome(clickhouse.url, 'mallory'),
    unreachable: await outcome('http://127.0.0.1:1', 'jane'),
  }).toEqual({
    accepted: 'accepted',
    rejected: 'auth: invalid_credentials',
    unreachable: 'unavailable',
  });
});

it('does not contact ClickHouse after cancellation', async () => {
  lifetime.abort();
  await expect(
    checkClickHouseAccount(
      { clickhouse: { external: { hosts: clickhouse.url } } },
      0,
      { username: 'jane', password: 'secret' },
      lifetime.signal,
    ),
  ).rejects.toBe(lifetime.signal.reason);
});

it.each(['probe', 'validation'] as const)('aborts an in-flight %s request', async (phase) => {
  const received = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    if (phase === 'probe' || request.method === 'POST') {
      received.resolve();
    } else {
      response.end('Ok.');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected TCP listener');
  }
  try {
    const operation = checkClickHouseAccount(
      { clickhouse: { external: { hosts: `http://127.0.0.1:${address.port}` } } },
      0,
      { username: 'jane', password: 'secret' },
      lifetime.signal,
    );
    const rejection = expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    await received.promise;
    lifetime.abort();
    await rejection;
  } finally {
    lifetime.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
