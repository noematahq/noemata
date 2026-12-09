import { describe, expect, it } from 'vitest';
import type { ServerBinding } from './server_binding.ts';
import { getLocalServerUrl } from './server_url.ts';

const BINDING: ServerBinding = {
  port: 3000,
  hostname: 'localhost',
  scheme: 'http',
  portFromProject: true,
};

describe('getLocalServerUrl', () => {
  it('uses the scheme, hostname and port the server binds', () => {
    expect(getLocalServerUrl(BINDING)).toBe('http://localhost:3000');
    expect(getLocalServerUrl({ ...BINDING, scheme: 'https', port: 8443 })).toBe(
      'https://localhost:8443',
    );
    expect(getLocalServerUrl({ ...BINDING, hostname: '127.0.0.1' })).toBe('http://127.0.0.1:3000');
  });

  it('reports a wildcard bind address as localhost', () => {
    // Where the browser reaches this host — `http://0.0.0.0:3000` is not.
    expect(getLocalServerUrl({ ...BINDING, hostname: '0.0.0.0' })).toBe('http://localhost:3000');
    expect(getLocalServerUrl({ ...BINDING, hostname: '::' })).toBe('http://localhost:3000');
  });

  it('brackets an IPv6 hostname', () => {
    expect(getLocalServerUrl({ ...BINDING, hostname: '::1' })).toBe('http://[::1]:3000');
  });
});
