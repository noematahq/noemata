import { afterEach, assert, expect, it, vi } from 'vitest';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { HTTPRequest } from '@noemata/frames-schema/effects/http_schema.ts';
import { SecretResolutionError } from '@noemata/secrets/shared/secret_resolution_error.ts';
import type { SecretResolver } from '@noemata/secrets/shared/secret_resolver.ts';
import { effectHarness } from './testing/effect_harness.ts';
import type { HTTPTransport } from './http_transport.ts';

const path = '@frames/token.secret.json';
const definition: SecretDefinition = { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } };
const handle = { '@expr/secret': path };
const from = { '@expr/from_rows': [{ id: 1 }] };
const harnesses: ReturnType<typeof effectHarness>[] = [];
afterEach(() => {
  for (const h of harnesses.splice(0)) {
    h.controller.abort();
  }
});
function harness(
  transport: HTTPTransport | null,
  secrets: SecretResolver | null,
  sources: Record<string, SecretDefinition> = { [path]: definition },
) {
  const h = effectHarness(transport, undefined, [], secrets, sources);
  harnesses.push(h);
  return h;
}

it.each([
  [{ bearer: handle }, 'token-abc', 'Bearer token-abc'],
  [
    { basic: { username: 'alice', password: handle } },
    'päss:word',
    `Basic ${btoa('alice:p\xc3\xa4ss:word')}`,
  ],
] satisfies Array<[NonNullable<HTTPRequest['authentication']>, string, string]>)(
  'resolves opaque credentials only at the transport boundary',
  async (authentication, value, expected) => {
    const resolve = vi.fn<SecretResolver['resolve']>(async () => value);
    const send = vi.fn<HTTPTransport>(async (request) => {
      expect(request.headers.get('authorization')).toBe(expected);
      return new Response(null, { status: 204 });
    });
    const h = harness(send, { resolve });
    const steps: WorkflowStepsInput = [
      from,
      { '@expr/http': { url: 'https://example.com', authentication } },
    ];
    const result = await h.run(steps);
    assert('completed' in result);
    expect(resolve.mock.calls[0]?.slice(0, 2)).toEqual([path, definition]);
    expect(JSON.stringify(result)).not.toContain(value);
    await h.run(steps, result.completed.outputs);
    expect([resolve.mock.calls.length, send.mock.calls.length]).toEqual([1, 1]);
  },
);

it.each([
  { authentication: { bearer: { '@expr/literal': 'plaintext' } } },
  { authentication: { bearer: handle }, headers: { Authorization: 'conflict' } },
  { authentication: { basic: { username: 'bad:name', password: handle } } },
] satisfies Array<Partial<HTTPRequest>>)(
  'rejects invalid authentication without sending',
  async (props) => {
    const send = vi.fn<HTTPTransport>();
    const h = harness(send, { resolve: async () => 'token' });
    expect(
      'failed' in (await h.run([from, { '@expr/http': { url: 'https://example.com', ...props } }])),
    ).toBe(true);
    expect(send).not.toHaveBeenCalled();
  },
);

it.each(['token\r\ninjected: header', ' token ', 'x'.repeat(1024 * 1024)])(
  'rejects invalid or oversized bearer credentials',
  async (value) => {
    const send = vi.fn<HTTPTransport>();
    const h = harness(send, { resolve: async () => value });
    const result = await h.run([
      from,
      { '@expr/http': { url: 'https://example.com', authentication: { bearer: handle } } },
    ]);
    expect('failed' in result).toBe(true);
    expect(send).not.toHaveBeenCalled();
  },
);

it('requires the pinned declaration and both host grants', async () => {
  const send = vi.fn<HTTPTransport>();
  const resolve = vi.fn<SecretResolver['resolve']>(async () => 'token');
  const runs = [harness(null, { resolve }), harness(send, null), harness(send, { resolve }, {})];
  for (const h of runs) {
    expect(
      'failed' in
        (await h.run([
          from,
          { '@expr/http': { url: 'https://example.com', authentication: { bearer: handle } } },
        ])),
    ).toBe(true);
  }
  expect(resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('sanitizes resolver errors and bounds resolution by the HTTP timeout', async () => {
  const send = vi.fn<HTTPTransport>();
  const fail = harness(send, {
    resolve: async () => {
      throw new Error('credential-material');
    },
  });
  const result = await fail.run([
    from,
    { '@expr/http': { url: 'https://example.com', authentication: { bearer: handle } } },
  ]);
  expect('failed' in result).toBe(true);
  expect(JSON.stringify(result)).not.toContain('credential-material');
  let resolutionSignal: AbortSignal | null = null;
  const slow = harness(send, {
    resolve: (_path, _definition, signal) => {
      resolutionSignal = signal;
      return new Promise<string>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    },
  });
  const timed = await slow.run([
    from,
    {
      '@expr/http': {
        url: 'https://example.com',
        authentication: { bearer: handle },
        timeout_ms: 5,
      },
    },
  ]);
  expect('failed' in timed).toBe(true);
  expect(resolutionSignal).toMatchObject({ aborted: true });
  expect(send).not.toHaveBeenCalled();
});

it.each([
  [{ bearer: { '@expr/literal': 'private-token' } }, {}, 'must be an @expr/secret reference'],
  [
    { bearer: handle },
    { Authorization: 'private-token' },
    'Use either authentication or an Authorization header',
  ],
  [
    { basic: { username: 'private:name', password: handle } },
    {},
    'Basic username must be a string without colons',
  ],
] satisfies Array<[NonNullable<HTTPRequest['authentication']>, Record<string, string>, string]>)(
  'reports actionable authentication validation without retaining input values',
  async (authentication, headers, message) => {
    const send = vi.fn<HTTPTransport>();
    const h = harness(send, { resolve: async () => 'private-token' });
    const result = await h.run([
      from,
      { '@expr/http': { url: 'https://example.com', authentication, headers } },
    ]);
    assert('failed' in result);
    expect(result.failed.error.message).toContain(message);
    expect(result.failed.error.message).not.toContain('private');
    expect(send).not.toHaveBeenCalled();
  },
);

it('preserves safe resolution guidance but discards provider messages and causes', async () => {
  const send = vi.fn<HTTPTransport>();
  const error = new SecretResolutionError('missing_env');
  error.message = 'private-token';
  error.cause = new Error('private-token');
  const h = harness(send, {
    resolve: async () => {
      throw error;
    },
  });
  const result = await h.run([
    from,
    { '@expr/http': { url: 'https://example.com', authentication: { bearer: handle } } },
  ]);
  assert('failed' in result);
  expect(result.failed.error.message).toContain(
    'Set it in the executing host environment and restart the host',
  );
  expect(result.failed.error.message).not.toContain('private-token');
  let failure: unknown = result.failed.error;
  while (failure instanceof Error) {
    expect(failure.message).not.toContain('private-token');
    expect(failure).not.toBe(error);
    failure = failure.cause;
  }
  expect(failure).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});
