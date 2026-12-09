import { describe, expect, it } from 'vitest';
import { deriveIdleSocketTTL, parseKeepAliveTimeout } from './keep_alive_timeout.ts';

describe('parseKeepAliveTimeout', () => {
  it('reads the seconds ClickHouse advertises', () => {
    expect(parseKeepAliveTimeout('timeout=30, max=9999')).toBe(30_000);
    expect(parseKeepAliveTimeout('timeout=3')).toBe(3000);
  });

  it('is undefined for anything it cannot read', () => {
    const readings = ['', 'max=9999', 'timeout=', 'timeout=abc', 'timeout=0'].map((header) =>
      parseKeepAliveTimeout(header),
    );
    expect(readings).toEqual(readings.map(() => undefined));
    expect(parseKeepAliveTimeout(null)).toBeUndefined();
  });
});

describe('deriveIdleSocketTTL', () => {
  it('stays below what the server advertises', () => {
    // The whole point: never reuse a socket the server may already have closed.
    for (const advertised of [3000, 10_000, 30_000, 600_000]) {
      expect(deriveIdleSocketTTL(advertised)).toBeLessThan(advertised);
    }
  });

  it('follows a generous server up to a ceiling', () => {
    // 30s advertised (self-hosted default here) should not leave us discarding
    // healthy sockets at 2.5s — but nor should we trust a very old idle socket,
    // which something in between may have dropped without telling us.
    expect(deriveIdleSocketTTL(30_000)).toBe(10_000);
    expect(deriveIdleSocketTTL(6000)).toBe(5000);
  });

  it('never goes below the safe default, however mean the server is', () => {
    expect(deriveIdleSocketTTL(3000)).toBe(2500);
    expect(deriveIdleSocketTTL(500)).toBe(2500);
    expect(deriveIdleSocketTTL(undefined)).toBe(2500);
  });
});
