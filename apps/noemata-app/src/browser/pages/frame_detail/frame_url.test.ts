import { describe, it, expect } from 'vitest';
import { defaultParseSearch } from '@tanstack/react-router';
import {
  ambientParams,
  buildFrameHref,
  buildFrameHrefOptions,
  buildRouteHref,
  withAmbientSearch,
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

describe('buildFrameHrefOptions', () => {
  it('keeps path and query apart, so the router can compare the path alone', () => {
    expect(
      buildFrameHrefOptions(
        'service/{ServiceName}',
        { ServiceName: 'checkout' },
        { from: 'now-1h', to: 'now' },
      ),
    ).toEqual({
      to: '/@frames/service/checkout',
      search: { from: 'now-1h', to: 'now' },
    });
  });
});

describe('ambientParams', () => {
  const routeDefault = { from: 'now-24h', comparison: { value: -1, unit: 'days' as const } };

  function read(search: string): Record<string, string> {
    return Object.fromEntries(new URLSearchParams(search));
  }

  it('is the window the route shows, by the URL and the route default', () => {
    expect({
      no_url_range: ambientParams(read(''), routeDefault),
      url_range: ambientParams(read('from=now-7d&to=now&tab=logs'), routeDefault),
      lone_bound: ambientParams(read('from=now-7d'), routeDefault),
    }).toEqual({
      no_url_range: { compare: '-1d', from: 'now-24h', to: 'now' },
      url_range: { compare: '-1w', from: 'now-7d', to: 'now' },
      lone_bound: { compare: '-1d', from: 'now-24h', to: 'now' },
    });
  });

  it('keeps epoch-millisecond bounds, which the router parses into numbers', () => {
    expect({
      seeded: ambientParams({ from: 1781200800000, to: 1781204400000 }, routeDefault),
      unseeded: ambientParams({ from: 1781200800000, to: 1781204400000 }, null),
    }).toEqual({
      seeded: {
        compare: '-1d',
        from: '2026-06-11T18:00:00.000Z',
        to: '2026-06-11T19:00:00.000Z',
      },
      unseeded: { from: '1781200800000', to: '1781204400000' },
    });
  });

  it('falls back to the route default for a bound beyond the Date range', () => {
    // The router parses `99999999999999999999` into the number `1e20`.
    const search = defaultParseSearch('?from=99999999999999999999&to=now');
    expect(ambientParams(search, routeDefault)).toEqual({
      compare: '-1d',
      from: 'now-24h',
      to: 'now',
    });
  });

  it('is the URL params as they are on a route that seeds no timerange', () => {
    expect(ambientParams(read('from=now-7d&tab=logs'), null)).toEqual({ from: 'now-7d' });
  });
});

describe('withAmbientSearch', () => {
  it('adds the ambient params, sorted, without overriding a param the href holds', () => {
    expect(
      withAmbientSearch('/@frames/service/a%2Fb?to=now-1h&Env=prod', {
        from: 'now-24h',
        to: 'now',
      }),
    ).toBe('/@frames/service/a%2Fb?Env=prod&from=now-24h&to=now-1h');
  });

  it('leaves an href unchanged without ambient params', () => {
    expect(withAmbientSearch('/@frames/my-frame', {})).toBe('/@frames/my-frame');
  });
});
