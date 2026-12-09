import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DBChannel } from '@noemata/client/types.ts';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import type { DBConnectionConfig } from '@noemata/app-config/config/db/db_config.ts';
import {
  InvalidReadOnlyLevelError,
  ReservedQuerySettingError,
} from '@noemata/specs/model/db/clickhouse_query_settings_errors.ts';
import { createDBChannel } from './create_db_channel.ts';

let respond: (response: ServerResponse) => void;
let requests: string[];
const server = createServer((request, response) => {
  requests.push(request.url ?? '');
  respond(response);
});
let hosts: string;
let lifetime: AbortController;
const channels: DBChannel[] = [];

beforeEach(async () => {
  lifetime = new AbortController();
  requests = [];
  respond = (response) => response.writeHead(200, { 'keep-alive': 'timeout=30' }).end('Ok.\n');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP listener');
  }
  hosts = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  lifetime.abort();
  await Promise.all(channels.splice(0).map((channel) => channel.close()));
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

it('constructs a credential-free channel without network I/O when probing is disabled', async () => {
  const channel = await createDBChannel(
    { clickhouse: { hosts } },
    {
      coordination: 'none',
      probe: false,
      signal: lifetime.signal,
    },
  );
  channels.push(channel);
  expect({ address: channel.address, requests }).toEqual({ address: hosts, requests: [] });
});

it('passes connection settings and database coordination through the shared factory', async () => {
  const open = vi.spyOn(ClickHouseChannel, 'open');
  channels.push(
    await createDBChannel(
      {
        clickhouse: { hosts, request_timeout: 15, max_server_connections: 3, compression: false },
      },
      {
        coordination: { database: { name: 'deployment' } },
        probe: true,
        signal: lifetime.signal,
      },
    ),
  );
  expect(open).toHaveBeenCalledWith(
    {
      hosts,
      request_timeout: 15,
      max_server_connections: 3,
      compression: false,
      coordination: { clickhouse_keeper: { database: 'deployment' } },
    },
    lifetime.signal,
  );
  expect(requests).toEqual(['/ping']);
});

it('does not start a probe after cancellation', async () => {
  lifetime.abort();
  await expect(
    createDBChannel(
      { clickhouse: { hosts } },
      {
        coordination: 'none',
        probe: true,
        signal: lifetime.signal,
      },
    ),
  ).rejects.toBe(lifetime.signal.reason);
  expect(requests).toEqual([]);
});

it('cancels a pending probe with the caller lifetime', async () => {
  const received = Promise.withResolvers<void>();
  respond = () => received.resolve();
  const pending = createDBChannel(
    { clickhouse: { hosts } },
    {
      coordination: 'none',
      probe: true,
      signal: lifetime.signal,
    },
  );
  const reason = new Error('Command ended');
  const rejection = expect(pending).rejects.toBe(reason);
  await received.promise;
  lifetime.abort(reason);
  await rejection;
});

it('uses fallback settings after the probe deadline without aborting the caller', async () => {
  const timeout = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) =>
    timeout(callback, ms === 2000 ? 50 : ms, ...args),
  );
  respond = () => {};
  channels.push(
    await createDBChannel(
      { clickhouse: { hosts } },
      {
        coordination: 'none',
        probe: true,
        signal: lifetime.signal,
      },
    ),
  );
  expect(lifetime.signal.aborted).toBe(false);
});

it.each([
  [
    '`readonly` in the query settings',
    { query_settings: { readonly: 0 } },
    ReservedQuerySettingError,
  ],
  ['a read-only level of 0', { readonly: 0 }, InvalidReadOnlyLevelError],
] as const)('rejects %s', async (_name, clickhouse, error) => {
  await expect(
    createDBChannel(
      // Server config is not schema-validated, so an out-of-range level can reach this point.
      { clickhouse: { hosts, ...clickhouse } } as DBConnectionConfig,
      { coordination: 'none', probe: false, signal: lifetime.signal },
    ),
  ).rejects.toThrow(error);
});
