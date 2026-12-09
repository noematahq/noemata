import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { Socket } from 'node:net';
import { expect, it } from 'vitest';
import { ClickHouseChannel } from './channel.ts';

it('keeps a reused socket alive during another client request and expires it when idle', async () => {
  const lifetime = new AbortController();
  const sockets = new Set<Socket>();
  const server = http.createServer((request, response) => {
    sockets.add(request.socket);
    request.resume();
    const database = new URL(request.url!, 'http://localhost').searchParams.get('database');
    void (async () => {
      if (database === 'second') {
        await delay(3000, undefined, { signal: lifetime.signal });
      }
      response.end();
    })().catch(() => response.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP listener');
  }
  const channel = new ClickHouseChannel({
    hosts: `http://127.0.0.1:${address.port}`,
    coordination: 'none',
    request_timeout: 10,
  });
  const connection = (database: string) =>
    channel.as({ database, auth: { username: 'default', password: '' } });
  try {
    await connection('first').resources.command('SELECT 1', lifetime.signal);
    await connection('second').resources.command('SELECT 2', lifetime.signal);
    expect(sockets.size).toBe(1);
    await expect.poll(() => [...sockets][0]?.destroyed, { timeout: 4000 }).toBe(true);
    await connection('first').resources.command('SELECT 3', lifetime.signal);
    expect(sockets.size).toBe(2);
  } finally {
    lifetime.abort();
    await channel.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15_000);
