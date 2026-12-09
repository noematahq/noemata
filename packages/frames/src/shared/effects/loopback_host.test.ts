import { expect, it } from 'vitest';
import { isLoopbackHost } from '@noemata/std/loopback_host.ts';
import { prepareHTTPRequest } from './http_request.ts';

it.each(['localhost', '127.0.0.1', '127.255.255.255', '[::1]'])(
  'accepts loopback URL syntax for %s, subject to the host grant',
  (host) => {
    const url = `http://${host}:1234/path`;
    expect(isLoopbackHost(host)).toBe(true);
    expect(prepareHTTPRequest({ url }, url, [], null).url).toBe(url);
  },
);

it.each([
  'localhost.evil.test',
  '127.0.0.1.evil.test',
  '[::ffff:127.0.0.1]',
  '10.0.0.1',
  'example.com',
])('rejects non-loopback plain HTTP to %s', (host) => {
  const url = `http://${host}`;
  expect(isLoopbackHost(host)).toBe(false);
  expect(() => prepareHTTPRequest({ url }, url, [], null)).toThrow();
});
