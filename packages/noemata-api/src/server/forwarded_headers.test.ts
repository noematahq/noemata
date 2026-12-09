import { describe, expect, it } from 'vitest';
import { pickForwardedHeaders } from './forwarded_headers.ts';

const ALLOWED = ['content-type', 'traceparent'] as const;

function serialize(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers].sort(([a], [b]) => a.localeCompare(b)));
}

describe('pickForwardedHeaders', () => {
  it('keeps allowlisted headers and drops everything else', () => {
    const picked = pickForwardedHeaders(
      {
        'content-type': 'application/json',
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
        cookie: 'session=super-secret',
        authorization: 'Basic abc',
        'user-agent': 'browser',
      },
      ALLOWED,
    );

    expect(serialize(picked)).toEqual({
      'content-type': 'application/json',
      traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
    });
  });

  it('relays a repeated header in full rather than dropping it', () => {
    const picked = pickForwardedHeaders({ 'content-type': ['text/plain', 'text/csv'] }, ALLOWED);
    expect(picked.get('content-type')).toBe('text/plain, text/csv');
  });

  it('skips an absent header instead of forwarding an empty value', () => {
    const picked = pickForwardedHeaders({ 'content-type': undefined }, ALLOWED);
    expect(picked.has('content-type')).toBe(false);
  });

  it('drops HTTP/2 pseudo-headers, which are never allowlisted', () => {
    const picked = pickForwardedHeaders({ ':method': 'POST', ':path': '/x' }, ALLOWED);
    expect(serialize(picked)).toEqual({});
  });
});
