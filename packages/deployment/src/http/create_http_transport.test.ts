import { lookup } from 'node:dns';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { IncomingMessage, type ClientRequest } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { CredentialCipher } from '@noemata/secrets/server/credential_cipher.ts';
import { AtomicCredentialStore } from '@noemata/secrets/server/atomic_credential_store.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { createPreviewHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import type { EffectHTTPRequest } from '@noemata/frames/shared/effects/http_transport.ts';
import { executeHTTPRequest } from '@noemata/frames/shared/effects/execute_http_request.ts';
import { HTTP_BODY_LIMIT } from '@noemata/frames/shared/effects/http_limits.ts';
import { effectHarness } from '@noemata/frames/shared/effects/testing/effect_harness.ts';
import { fixedSecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createSecretCapability } from '../secrets/create_secret_capability.ts';
import { createHTTPTransport } from './create_http_transport.ts';

vi.mock('node:https', () => ({ request: vi.fn() }));
vi.mock('node:dns', () => ({ lookup: vi.fn() }));

const lifetime = new AbortController();
afterEach(() => vi.resetAllMocks());
afterAll(() => lifetime.abort());
const request: EffectHTTPRequest = {
  url: 'https://api.example.com/send',
  method: 'POST',
  headers: new Headers(),
  body: '{}',
  credentials: 'omit',
  redirect: 'error',
};
const transport = createHTTPTransport({ allowed_hosts: ['api.example.com'] })!;

it('requires an explicit host grant', () => {
  expect(createHTTPTransport(undefined)).toBeNull();
});

it.each([
  'https://other.example.com',
  'https://api.example.com.evil.test',
  'http://api.example.com',
  'https://api.example.com:8443',
  'https://user:pass@api.example.com',
  'https://api.example.com/#fragment',
  'https://127.0.0.1',
  'https://2130706433',
  'https://[::1]',
])('rejects forbidden destination %s before networking', async (url) => {
  await expect(transport({ ...request, url }, lifetime.signal)).rejects.toMatchObject({
    reason: 'host',
  });
  expect(httpsRequest).not.toHaveBeenCalled();
});

it.each([
  'Host',
  'Connection',
  'Content-Length',
  'Transfer-Encoding',
  'Proxy-Authorization',
  'Upgrade',
])('rejects routing header %s', async (header) => {
  await expect(
    transport({ ...request, headers: new Headers({ [header]: 'unsafe' }) }, lifetime.signal),
  ).rejects.toMatchObject({ reason: 'headers' });
  expect(httpsRequest).not.toHaveBeenCalled();
});

function captureRequest(status = 200, body = '{"ok":true}', extraHeaders: string[] = []) {
  let options: RequestOptions;
  const outgoing = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  vi.mocked(httpsRequest).mockImplementation((...args: unknown[]) => {
    options = args[1] as RequestOptions;
    const callback = args[2] as (message: IncomingMessage) => void;
    const response = new IncomingMessage(new Socket());
    response.statusCode = status;
    response.rawHeaders = ['content-type', 'application/json', ...extraHeaders];
    response.headers = { 'content-type': 'application/json' };
    for (let i = 0; i < extraHeaders.length; i += 2) {
      response.headers[extraHeaders[i]] = extraHeaders[i + 1];
    }
    queueMicrotask(() => {
      callback(response);
      response.push(body);
      response.push(null);
    });
    return outgoing as ClientRequest;
  });
  return { options: () => options, outgoing };
}

it('uses isolated verified TLS, forwards authorization, and reads response headers and JSON', async () => {
  const captured = captureRequest(200, '{"ok":true}', ['x-request-id', '123']);
  const table = await executeHTTPRequest(
    transport,
    {
      ...request,
      headers: new Headers({ authorization: 'Bearer test-token' }),
    },
    1000,
    lifetime.signal,
  );
  expect(captured.options()).toMatchObject({
    agent: false,
    rejectUnauthorized: true,
    maxHeaderSize: HTTP_BODY_LIMIT,
    headers: { authorization: 'Bearer test-token', 'accept-encoding': 'identity' },
  });
  expect(table.toRecords()).toEqual([
    {
      status: 200,
      headers: { 'content-type': ['application/json'], 'x-request-id': ['123'] },
      body: { ok: true },
    },
  ]);
  expect(captured.options().signal?.aborted).toBe(true);
});

it.each([['127.0.0.1'], ['1.1.1.1', '169.254.169.254'], ['::ffff:127.0.0.1']])(
  'rejects unsafe socket DNS answers %j',
  async (...addresses) => {
    const captured = captureRequest();
    await transport(request, lifetime.signal);
    vi.mocked(lookup).mockImplementation((...args: unknown[]) => {
      const callback = args[2] as (
        error: null,
        addresses: { address: string; family: number }[],
      ) => void;
      callback(
        null,
        addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
      );
    });
    const callback = vi.fn();
    captured.options().lookup!('api.example.com', {}, callback);
    expect(callback.mock.calls[0][0]).toMatchObject({ reason: 'address' });
  },
);

it.each([false, true])(
  'supplies validated socket answers without another lookup (all=%s)',
  async (all) => {
    const captured = captureRequest();
    await transport(request, lifetime.signal);
    vi.mocked(lookup).mockImplementation((...args: unknown[]) => {
      const callback = args[2] as (
        error: null,
        addresses: { address: string; family: number }[],
      ) => void;
      callback(null, [{ address: '1.1.1.1', family: 4 }]);
    });
    const callback = vi.fn();
    captured.options().lookup!('api.example.com', { all }, callback);
    expect(callback.mock.calls).toEqual(
      all ? [[null, [{ address: '1.1.1.1', family: 4 }]]] : [[null, '1.1.1.1', 4]],
    );
    expect(lookup).toHaveBeenCalledTimes(1);
  },
);

it('does not follow redirects', async () => {
  captureRequest(302, '', ['location', 'https://elsewhere.test']);
  await expect(executeHTTPRequest(transport, request, 1000, lifetime.signal)).rejects.toMatchObject(
    { code: 'status', status: 302 },
  );
  expect(httpsRequest).toHaveBeenCalledTimes(1);
});

it('bounds response bytes', async () => {
  captureRequest(200, 'x'.repeat(HTTP_BODY_LIMIT + 1));
  await expect(executeHTTPRequest(transport, request, 1000, lifetime.signal)).rejects.toMatchObject(
    { code: 'response_size' },
  );
});

it('rejects aborted invocations before opening a request', async () => {
  const aborted = new AbortController();
  aborted.abort();
  await expect(transport(request, aborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(httpsRequest).not.toHaveBeenCalled();
});

it('rejects compressed responses and oversized requests', async () => {
  captureRequest(200, '', ['content-encoding', 'gzip']);
  await expect(executeHTTPRequest(transport, request, 1000, lifetime.signal)).rejects.toMatchObject(
    { reason: 'encoding' },
  );
  vi.mocked(httpsRequest).mockClear();
  await expect(
    transport({ ...request, body: 'x'.repeat(HTTP_BODY_LIMIT) }, lifetime.signal),
  ).rejects.toMatchObject({ code: 'request' });
  expect(httpsRequest).not.toHaveBeenCalled();
});

it('authenticates a compiled effect through the environment grant at the request boundary', async () => {
  const captured = captureRequest();
  const harness = effectHarness(
    transport,
    undefined,
    [],
    createSecretCapability(
      fixedSecretEnvironment({ NOEMATA_SECRET_TOKEN: 'test-token' }),
      null,
      null,
    ),
    { '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } } },
  );
  try {
    const result = await harness.run([
      { '@expr/from_rows': [{ id: 1 }] },
      {
        '@expr/http': {
          url: 'https://api.example.com/send',
          method: 'POST',
          authentication: { bearer: { '@expr/secret': '@frames/token.secret.json' } },
          body: { json: { ok: true } },
        },
      },
    ]);
    expect(result).toMatchObject({ completed: expect.anything() });
    expect(captured.options().headers).toMatchObject({ authorization: 'Bearer test-token' });
  } finally {
    harness.controller.abort();
  }
});

it('authenticates with the pinned managed revision instead of the newest stored value', async () => {
  const captured = captureRequest();
  const coordinator = temporaryLocalCoordinator();
  const store = new AtomicCredentialStore(
    'deployment',
    'shared',
    coordinator,
    new CredentialCipher('test', new Map([['test', 'ab'.repeat(32)]])),
  );
  const path = '@frames/token.secret.json';
  await store.create({ path, revision: 'r1' }, 'old-token', lifetime.signal);
  await store.create({ path, revision: 'r2' }, 'new-token', lifetime.signal);
  const read = vi.spyOn(store, 'read');
  const harness = effectHarness(
    transport,
    undefined,
    [],
    createSecretCapability(null, store, null),
    {
      [path]: { source: { managed: { revision: 'r1' } } },
    },
  );
  const steps: WorkflowStepsInput = [
    { '@expr/from_rows': [{ id: 1 }] },
    {
      '@expr/http': {
        url: 'https://api.example.com/send',
        authentication: { bearer: { '@expr/secret': path } },
      },
    },
  ];
  try {
    const result = await harness.run(steps);
    expect(result).toMatchObject({ completed: expect.anything() });
    expect(captured.options().headers).toMatchObject({ authorization: 'Bearer old-token' });
    expect(read.mock.calls[0]?.[0]).toEqual({ path, revision: 'r1' });
    expect(JSON.stringify(result)).not.toContain('old-token');
    const status = await store.status({ path, revision: 'r1' }, lifetime.signal);
    if (!('stored' in status)) {
      throw new Error('Expected stored credential');
    }
    await store.delete({ path, revision: 'r1' }, status.stored.hash, lifetime.signal);
    vi.mocked(httpsRequest).mockClear();
    expect(await harness.run(steps)).toHaveProperty('failed');
    expect(httpsRequest).not.toHaveBeenCalled();
    read.mockClear();
    const report = vi.fn();
    const preview = effectHarness(
      transport,
      undefined,
      [],
      createSecretCapability(null, store, null),
      {
        [path]: { source: { managed: { revision: 'r1' } } },
      },
      {
        http: createPreviewHTTPService(report),
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        log: () => {},
        emit: { send: () => {}, available: true },
      },
    );
    try {
      await preview.run(steps);
      expect(report).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
      expect(httpsRequest).not.toHaveBeenCalled();
    } finally {
      preview.controller.abort();
    }
  } finally {
    harness.controller.abort();
  }
});
