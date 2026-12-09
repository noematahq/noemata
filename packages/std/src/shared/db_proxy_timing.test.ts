import { describe, expect, it } from 'vitest';
import { formatDBProxyTiming, parseDBProxyTiming } from './db_proxy_timing.ts';

describe('DBProxyTiming on the wire', () => {
  it('round-trips a timing through the header value', () => {
    const value = formatDBProxyTiming({ queueS: 0.042, upstreamS: 1.2345678 });
    expect(value).toBe('noemata_queue;dur=42, noemata_upstream;dur=1234.568');
    const parsed = parseDBProxyTiming({ 'Server-Timing': value });
    expect(parsed?.queueS).toBe(0.042);
    // The header carries milliseconds to three decimals, so a second-valued
    // field comes back to microsecond precision rather than exactly.
    expect(parsed?.upstreamS).toBeCloseTo(1.234568, 6);
  });

  it('reads the metrics beside an intermediary’s own entries', () => {
    const headers = {
      'server-timing': 'cdn-cache;desc=HIT, noemata_upstream;dur=8.5, edge;dur=3',
    };
    expect(parseDBProxyTiming(headers)).toEqual({ queueS: 0, upstreamS: 0.0085 });
  });

  it('joins a repeated header before reading it', () => {
    const headers = { 'server-timing': ['edge;dur=3', 'noemata_queue;dur=12'] };
    expect(parseDBProxyTiming(headers)).toEqual({ queueS: 0.012, upstreamS: 0 });
  });

  it('reports nothing when no Noemata metric is present', () => {
    expect(parseDBProxyTiming(undefined)).toBeUndefined();
    expect(parseDBProxyTiming({})).toBeUndefined();
    expect(parseDBProxyTiming({ 'server-timing': '' })).toBeUndefined();
    expect(parseDBProxyTiming({ 'server-timing': 'cdn-cache;desc=HIT' })).toBeUndefined();
    expect(parseDBProxyTiming({ 'server-timing': 'noemata_queue;dur=nope' })).toBeUndefined();
  });
});
