import { lookup } from 'node:dns';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { HTTPEffectError } from '@noemata/frames/shared/effects/http_errors.ts';
import { executeHTTPRequest } from '@noemata/frames/shared/effects/execute_http_request.ts';
import type { EffectHTTPRequest } from '@noemata/frames/shared/effects/http_transport.ts';
import { createHTTPTransport } from './create_http_transport.ts';

vi.mock('node:dns', () => ({ lookup: vi.fn() }));
const lifetime = new AbortController();
afterEach(() => vi.resetAllMocks());
afterAll(() => lifetime.abort());
const transport = createHTTPTransport({ allowed_hosts: ['api.example.com'] })!;
const request: EffectHTTPRequest = {
  url: 'https://api.example.com/token-in-path',
  method: 'GET',
  headers: new Headers(),
  body: null,
  redirect: 'error',
  credentials: 'omit',
};

it('rejects a private answer through the real HTTPS socket lookup', async () => {
  vi.mocked(lookup).mockImplementation((...args: unknown[]) => {
    const callback = args[2] as (
      error: null,
      addresses: { address: string; family: number }[],
    ) => void;
    callback(null, [{ address: '127.0.0.1', family: 4 }]);
  });
  await expect(executeHTTPRequest(transport, request, 1000, lifetime.signal)).rejects.toMatchObject(
    { reason: 'address' },
  );
  expect(lookup).toHaveBeenCalledTimes(1);
});

it('cancels an actual request while DNS is pending and ignores a late answer', async () => {
  let finish: (() => void) | undefined;
  vi.mocked(lookup).mockImplementation((...args: unknown[]) => {
    const callback = args[2] as (
      error: null,
      addresses: { address: string; family: number }[],
    ) => void;
    finish = () => callback(null, [{ address: '1.1.1.1', family: 4 }]);
  });
  await expect(executeHTTPRequest(transport, request, 10, lifetime.signal)).rejects.toMatchObject({
    code: 'timeout',
  });
  expect(finish).toBeDefined();
  finish!();
});

it('does not expose native DNS messages containing the destination', async () => {
  vi.mocked(lookup).mockImplementation((...args: unknown[]) => {
    const callback = args[2] as (error: Error) => void;
    callback(new Error('lookup api.example.com token-in-path'));
  });
  await expect(executeHTTPRequest(transport, request, 1000, lifetime.signal)).rejects.toEqual(
    new HTTPEffectError('transport'),
  );
});

it.each(['1.1.1.1', '10.0.0.1'])(
  'rejects localhost DNS escaping loopback to %s',
  async (address) => {
    vi.mocked(lookup).mockImplementation((...args: unknown[]) => {
      const callback = args[2] as (
        error: null,
        addresses: { address: string; family: number }[],
      ) => void;
      callback(null, [
        { address: '127.0.0.1', family: 4 },
        { address, family: 4 },
      ]);
    });
    const local = createHTTPTransport({ allowed_hosts: [], allow_localhost: true })!;
    await expect(
      executeHTTPRequest(
        local,
        { ...request, url: 'http://localhost:12345' },
        1000,
        lifetime.signal,
      ),
    ).rejects.toMatchObject({ reason: 'address' });
  },
);
