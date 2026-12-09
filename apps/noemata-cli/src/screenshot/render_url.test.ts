import { describe, expect, it } from 'vitest';
import { buildRenderUrl } from './render_url.ts';

function url(overrides: Partial<Parameters<typeof buildRenderUrl>[0]> = {}): string {
  return buildRenderUrl({
    serverUrl: 'https://localhost:3228',
    routeId: 'services/checkout',
    params: {},
    urlState: {},
    window: undefined,
    ...overrides,
  });
}

describe('buildRenderUrl', () => {
  it('addresses the chrome-less route for a static id', () => {
    expect(url()).toBe('https://localhost:3228/render/@frames/services/checkout');
  });

  it('substitutes params into the pattern segments', () => {
    expect(url({ routeId: 'services/{ServiceName}', params: { ServiceName: 'checkout' } })).toBe(
      'https://localhost:3228/render/@frames/services/checkout',
    );
  });

  it('leaves params the pattern does not consume as query', () => {
    expect(
      url({
        routeId: 'services/{ServiceName}',
        params: { ServiceName: 'checkout', Env: 'prod' },
      }),
    ).toBe('https://localhost:3228/render/@frames/services/checkout?Env=prod');
  });

  it('encodes a param value containing a slash per segment, keeping the boundary', () => {
    // Without per-segment encoding this joins to `endpoints/GET /api/products`
    // and reads back as three segments — a different frame.
    expect(
      url({ routeId: 'endpoints/{Endpoint}', params: { Endpoint: 'GET /api/products' } }),
    ).toBe('https://localhost:3228/render/@frames/endpoints/GET%20%2Fapi%2Fproducts');
  });

  it('refuses a route whose dynamic segment was never supplied', () => {
    // The app resolves `{ServiceName}` as a literal rather than rejecting it,
    // rendering a frame bound to an entity that does not exist — chrome and
    // panels intact, all of them empty. Failing here keeps that picture from
    // being taken at all.
    expect(() => url({ routeId: 'services/{ServiceName}' })).toThrow(
      'Missing --param for `ServiceName`',
    );
  });

  it('names every unsupplied segment, not just the first', () => {
    expect(() => url({ routeId: 'k8s/{Cluster}/{Pod}' })).toThrow(
      'Missing --param for `Cluster`, `Pod`',
    );
  });

  it('carries the window as the readable from/to pair', () => {
    expect(url({ window: { from: 'now-1h', to: 'now' } })).toBe(
      'https://localhost:3228/render/@frames/services/checkout?from=now-1h&to=now',
    );
  });

  it('sorts the query so a re-shot capture addresses the same URL', () => {
    expect(url({ urlState: { tab: 'latency', zoom: '2' }, params: { Env: 'prod' } })).toBe(
      'https://localhost:3228/render/@frames/services/checkout?Env=prod&tab=latency&zoom=2',
    );
  });
});
