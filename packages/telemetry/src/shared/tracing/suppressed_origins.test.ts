import { describe, expect, it } from 'vitest';
import { isSuppressedOutgoingRequest, suppressOutgoingRequestSpans } from './suppressed_origins.ts';

describe('suppressOutgoingRequestSpans', () => {
  it('matches the registered authority however the request spells it', () => {
    const release = suppressOutgoingRequestSpans('http://clickhouse.svc:8123');

    expect(isSuppressedOutgoingRequest({ hostname: 'clickhouse.svc', port: 8123 })).toBe(true);
    expect(isSuppressedOutgoingRequest({ host: 'CLICKHOUSE.svc', port: '8123' })).toBe(true);
    expect(isSuppressedOutgoingRequest({ hostname: 'clickhouse.svc', port: 9000 })).toBe(false);
    expect(isSuppressedOutgoingRequest({ hostname: 'collector.svc', port: 8123 })).toBe(false);

    release();
    expect(isSuppressedOutgoingRequest({ hostname: 'clickhouse.svc', port: 8123 })).toBe(false);
  });

  it.each([
    ['http://[::1]:8123', '::1', 8123, 'http:'],
    ['https://[::1]', '[::1]', undefined, 'https:'],
    ['https://[2001:db8::a]:8443', '2001:DB8::A', 8443, 'https:'],
  ] as const)('matches IPv6 request authorities for %s', (origin, hostname, port, protocol) => {
    const release = suppressOutgoingRequestSpans(origin);
    try {
      expect({
        hostname: isSuppressedOutgoingRequest({ hostname, port, protocol }),
        host: isSuppressedOutgoingRequest({ host: hostname, port, protocol }),
        otherPort: isSuppressedOutgoingRequest({ hostname, port: 9999, protocol }),
        otherAddress: isSuppressedOutgoingRequest({ hostname: '::2', port, protocol }),
      }).toEqual({ hostname: true, host: true, otherPort: false, otherAddress: false });
    } finally {
      release();
    }
    expect(isSuppressedOutgoingRequest({ hostname, port, protocol })).toBe(false);
  });

  it('applies the scheme default port and refcounts registrations', () => {
    const first = suppressOutgoingRequestSpans('https://db.example');
    const second = suppressOutgoingRequestSpans('https://db.example:443');

    const request = { protocol: 'https:', hostname: 'db.example' };
    expect(isSuppressedOutgoingRequest(request)).toBe(true);
    first();
    first();
    expect(isSuppressedOutgoingRequest(request)).toBe(true);
    second();
    expect(isSuppressedOutgoingRequest(request)).toBe(false);
  });
});
