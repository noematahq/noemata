import { afterEach, describe, it, expect } from 'vitest';
import {
  buildRouteHref,
  buildFrameHref,
  buildFrameLink,
  buildFrameLinkOptions,
  buildRouteLink,
  buildRouteLinkOptions,
} from './frame_url.ts';

describe('buildRouteHref', () => {
  it('builds a simple path', () => {
    expect(buildRouteHref('my-frame')).toBe('/@frames/my-frame');
  });

  it('builds a path with query params sorted alphabetically', () => {
    expect(
      buildRouteHref('service', {
        region: 'us-east',
        customer_id: '123',
      }),
    ).toBe('/@frames/service?customer_id=123&region=us-east');
  });

  it('ignores empty params object', () => {
    expect(buildRouteHref('my-frame', {})).toBe('/@frames/my-frame');
  });

  it('encodes special characters in the frame ID', () => {
    expect(buildRouteHref('my frame')).toBe('/@frames/my%20frame');
  });

  it('encodes special characters in param values', () => {
    expect(buildRouteHref('svc', { name: 'a b' })).toBe('/@frames/svc?name=a+b');
  });

  it('substitutes placeholders into the path and keeps extra params in the query', () => {
    expect(
      buildRouteHref('service/{ServiceName}/traces/{TraceId}', {
        ServiceName: 'checkout',
        TraceId: 'abc123',
        region: 'us-east',
      }),
    ).toBe('/@frames/service/checkout/traces/abc123?region=us-east');
  });

  it('leaves @ literal in a substituted path segment', () => {
    expect(buildRouteHref('users/{UserId}', { UserId: 'd@e.com' })).toBe('/@frames/users/d@e.com');
  });

  it('encodes a / inside a substituted value as one segment', () => {
    expect(buildRouteHref('p/{Path}', { Path: 'a/b' })).toBe('/@frames/p/a%2Fb');
  });
});

describe('buildFrameHref', () => {
  // The pattern builder encodes; this one takes ids that are already the
  // codec's output (`matchRoute`, `getFrameId`, `frameEntryFrameId`).
  // Re-encoding those turns `%2F` into `%252F` and the link stops resolving.
  it('passes an already-encoded frame id through untouched', () => {
    const instanceId = 'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder';
    expect(buildFrameHref(instanceId)).toBe(`/@frames/${instanceId}`);
    expect(buildRouteHref(instanceId)).toBe(
      '/@frames/services/checkout/operations/oteldemo.CheckoutService%252FPlaceOrder',
    );
  });

  it('appends sorted query params without touching the path', () => {
    expect(buildFrameHref('p/a%2Fb', { to: 'now', from: 'now-1h' })).toBe(
      '/@frames/p/a%2Fb?from=now-1h&to=now',
    );
  });
});

describe('buildFrameLink', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('carries the ambient timerange onto a frame id', () => {
    window.history.replaceState(null, '', '/?from=now-1h&to=now');
    expect(buildFrameLink('p/a%2Fb')).toBe('/@frames/p/a%2Fb?from=now-1h&to=now');
  });
});

describe('buildRouteLink', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  function setSearch(search: string): void {
    window.history.replaceState(null, '', `/${search}`);
  }

  it('carries the ambient timerange from the live URL onto the target', () => {
    setSearch('?from=now-1h&to=now');
    expect(buildRouteLink('service/{ServiceName}', { ServiceName: 'checkout' })).toBe(
      '/@frames/service/checkout?from=now-1h&to=now',
    );
  });

  it('does not carry frame-local view state (only the ambient keys)', () => {
    setSearch('?from=now-1h&to=now&tab=logs');
    expect(buildRouteLink('my-frame')).toBe('/@frames/my-frame?from=now-1h&to=now');
  });

  it('lets explicit params override the ambient timerange', () => {
    setSearch('?from=now-1h&to=now');
    expect(buildRouteLink('my-frame', { from: 'now-7d', to: 'now' })).toBe(
      '/@frames/my-frame?from=now-7d&to=now',
    );
  });

  it('is a plain frame href when no ambient state is present', () => {
    expect(buildRouteLink('my-frame')).toBe('/@frames/my-frame');
  });
});

describe('explicit query params', () => {
  it('keeps `params` for placeholders and `query` for the query string', () => {
    expect(
      buildRouteHref('service/{ServiceName}', { ServiceName: 'checkout' }, { Env: 'prod' }),
    ).toBe('/@frames/service/checkout?Env=prod');
  });

  it('lets `query` win over a leftover `params` key of the same name', () => {
    expect(buildRouteHref('my-frame', { Env: 'dev' }, { Env: 'prod' })).toBe(
      '/@frames/my-frame?Env=prod',
    );
  });
});

describe('link options', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('keeps path and query apart, so the router can compare the path alone', () => {
    window.history.replaceState(null, '', '/?from=now-1h&to=now');

    expect(buildRouteLinkOptions('service/{ServiceName}', { ServiceName: 'checkout' })).toEqual({
      to: '/@frames/service/checkout',
      search: { from: 'now-1h', to: 'now' },
    });
    expect(buildFrameLinkOptions('p/a%2Fb')).toEqual({
      to: '/@frames/p/a%2Fb',
      search: { from: 'now-1h', to: 'now' },
    });
  });

  it('leaves a frame id untouched, as its href counterpart does', () => {
    expect(buildFrameLinkOptions('p/a%2Fb', { tab: 'logs' })).toEqual({
      to: '/@frames/p/a%2Fb',
      search: { tab: 'logs' },
    });
  });
});
