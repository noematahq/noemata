import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HTTPRequest } from '@noemata/frames-schema/effects/http_schema.ts';
import { prepareHTTPRequest } from './http_request.ts';
import { executeHTTPRequest } from './execute_http_request.ts';
import { HTTP_BODY_LIMIT } from './http_limits.ts';
import type { HTTPTransport } from './http_transport.ts';

const lifetimes: AbortController[] = [];
function signal() {
  const c = new AbortController();
  lifetimes.push(c);
  return c.signal;
}
afterEach(() => {
  for (const c of lifetimes.splice(0)) {
    c.abort();
  }
});
const request = prepareHTTPRequest({ url: 'https://example.com' }, 'https://example.com', [], null);

describe('bounded HTTP execution', () => {
  it.each([
    ['status', () => new Response('sensitive error', { status: 403 })],
    [
      'status',
      () => new Response(null, { status: 302, headers: { location: 'https://other.test' } }),
    ],
    [
      'response_json',
      () =>
        new Response('sensitive invalid JSON', {
          headers: { 'content-type': 'application/problem+json' },
        }),
    ],
    ['response_size', () => new Response('x'.repeat(HTTP_BODY_LIMIT + 1))],
  ] as const)('rejects %s without retaining response content', async (code, response) => {
    await expect(
      executeHTTPRequest(async () => response(), request, 1000, signal()),
    ).rejects.toMatchObject({ code });
  });

  it('cancels the body reader when the response exceeds the limit', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(HTTP_BODY_LIMIT + 1));
      },
      cancel,
    });
    await expect(
      executeHTTPRequest(async () => new Response(body), request, 1000, signal()),
    ).rejects.toMatchObject({ code: 'response_size' });
    expect(cancel).toHaveBeenCalled();
  });

  it('bounds waiting for response headers even when transport ignores cancellation', async () => {
    const transport = vi.fn<HTTPTransport>(() => new Promise(() => {}));
    await expect(executeHTTPRequest(transport, request, 5, signal())).rejects.toMatchObject({
      code: 'timeout',
    });
    expect(transport.mock.calls[0][1].aborted).toBe(true);
  });

  it('bounds response body reads', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    await expect(
      executeHTTPRequest(async () => new Response(body), request, 5, signal()),
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(cancel).toHaveBeenCalled();
  });

  it('sanitizes transport failures', async () => {
    await expect(
      executeHTTPRequest(
        async () => {
          throw new Error('secret URL/token');
        },
        request,
        1000,
        signal(),
      ),
    ).rejects.toMatchObject({
      message:
        '@expr/http: The HTTP request or response transfer failed. Check connectivity and the host destination policy.',
    });
  });

  it('decodes UTF-8 characters split across response chunks', async () => {
    const bytes = new TextEncoder().encode('hello 🌍');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 8));
        controller.enqueue(bytes.slice(8));
        controller.close();
      },
    });
    const table = await executeHTTPRequest(async () => new Response(body), request, 1000, signal());
    expect(table.toRecords()).toEqual([{ status: 200, headers: {}, body: 'hello 🌍' }]);
  });

  it('retains repeated raw headers and response arrays inside the body', async () => {
    const table = await executeHTTPRequest(
      async () => ({
        status: 200,
        redirected: false,
        headers: [
          ['Content-Type', 'application/json'],
          ['X-Test', 'one'],
          ['x-test', 'two'],
        ],
        body: new Response('[1,2]').body,
      }),
      request,
      1000,
      signal(),
    );
    expect(table.toRecords()).toEqual([
      {
        status: 200,
        headers: { 'content-type': ['application/json'], 'x-test': ['one', 'two'] },
        body: [1, 2],
      },
    ]);
  });

  it.each([
    'http://example.com',
    'file:///etc/passwd',
    'https://user:password@example.com',
    'https://example.com/#fragment',
  ])('rejects unsafe URL syntax: %s', (url) => {
    expect(() => prepareHTTPRequest({ url }, url, [], null)).toThrow(
      'url must be an absolute HTTPS URL, or HTTP to localhost/loopback, without credentials or a fragment.',
    );
  });

  it('encodes form values and rejects non-string form values', () => {
    const props: HTTPRequest = { url: 'https://example.com', method: 'POST', body: { form: {} } };
    expect(prepareHTTPRequest(props, props.url, [], { text: 'a & b' }).body).toBe('text=a+%26+b');
    expect(() => prepareHTTPRequest(props, props.url, [], { text: 42 })).toThrow(
      'body.form must evaluate to an object with string values.',
    );
  });
});

it.each([
  [{ url: 'invalid-private-url' }, 'invalid-private-url', [], null, 'url'],
  [
    { url: 'https://example.com', headers: { 'bad\nheader': 'private' } },
    'https://example.com',
    ['private'],
    null,
    'headers',
  ],
  [
    { url: 'https://example.com', method: 'POST', body: { text: '' } },
    'https://example.com',
    [],
    42,
    'text',
  ],
  [
    { url: 'https://example.com', body: { text: '' } },
    'https://example.com',
    [],
    'private',
    'method_body',
  ],
  [
    { url: 'https://example.com', method: 'POST', body: { text: '' } },
    'https://example.com',
    [],
    'x'.repeat(HTTP_BODY_LIMIT),
    'size',
  ],
] satisfies Array<[HTTPRequest, unknown, unknown[], unknown, string]>)(
  'identifies the invalid request field without exposing evaluated values',
  (props, url, headers, body, reason) => {
    expect(() => prepareHTTPRequest(props, url, headers, body)).toThrowError(
      expect.objectContaining({
        code: 'request',
        reason,
        message: expect.not.stringContaining('private'),
      }),
    );
  },
);
