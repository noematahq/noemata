import { describe, expect, it } from 'vitest';
import { RUNTIME_CACHING, type RuntimeCaching } from './service_worker_caching.ts';

const ORIGIN = 'https://noemata.example';

type RouteMatch = Extract<RuntimeCaching['urlPattern'], (options: never) => unknown>;
type MatchOptions = Parameters<RouteMatch>[0];

/**
 * The arguments the service worker passes a route predicate.
 *
 * `event` is never read by any of them, and its `ExtendableEvent` type has no
 * constructor (nor even a global name) outside a worker — so it is spelled via
 * the parameter type rather than named, and narrowed from the plain `Event`
 * Node does provide.
 */
function matchOptions(url: URL, sameOrigin: boolean, mode: Request['mode']): MatchOptions {
  // The `Request` constructor in Node throws for `navigate` mode. Only a browser sends navigation requests.
  const request = Object.defineProperty(new Request(url), 'mode', { value: mode });
  return {
    url,
    sameOrigin,
    request,
    event: new Event('fetch') as MatchOptions['event'],
  };
}

/**
 * Which cache answers a path, or `network` if no route claims it.
 *
 * Workbox takes the first route whose pattern matches, so this walks them in
 * declaration order — the order itself is behaviour, not presentation.
 */
function cacheFor(path: string, sameOrigin = true, mode: Request['mode'] = 'cors'): string {
  const url = new URL(path, ORIGIN);
  for (const rule of RUNTIME_CACHING) {
    const { urlPattern } = rule;
    const matched =
      typeof urlPattern === 'function'
        ? Boolean(urlPattern(matchOptions(url, sameOrigin, mode)))
        : new RegExp(urlPattern).test(url.href);
    if (matched) {
      return rule.options?.cacheName ?? 'unnamed';
    }
  }
  return 'network';
}

describe('runtime caching routes', () => {
  it('caches every hashed build asset', () => {
    const paths = [
      '/assets/workspace-E2XKQWuZ.js',
      '/assets/sql_worker-BbL3Yz2x.js',
      '/assets/index-CZmTRiaX.css',
      '/assets/icon-sprite-a1b2c3.svg',
      '/assets/google-sans-code-400.woff2',
    ];
    expect(Object.fromEntries(paths.map((path) => [path, cacheFor(path)]))).toEqual({
      '/assets/workspace-E2XKQWuZ.js': 'assets',
      '/assets/sql_worker-BbL3Yz2x.js': 'assets',
      '/assets/index-CZmTRiaX.css': 'assets',
      '/assets/icon-sprite-a1b2c3.svg': 'assets',
      '/assets/google-sans-code-400.woff2': 'fonts',
    });
  });

  it('leaves unhashed root files and API calls to the network', () => {
    const paths = ['/sw.js', '/favicon.svg', '/manifest.webmanifest', '/api/frames'];
    expect(Object.fromEntries(paths.map((path) => [path, cacheFor(path)]))).toEqual({
      '/sw.js': 'network',
      '/favicon.svg': 'network',
      '/manifest.webmanifest': 'network',
      '/api/frames': 'network',
    });
  });

  it('serves every page from the network', () => {
    const paths = ['/', '/@frames/services', '/login'];
    expect(
      Object.fromEntries(paths.map((path) => [path, cacheFor(path, true, 'navigate')])),
    ).toEqual({
      '/': 'network',
      '/@frames/services': 'network',
      '/login': 'network',
    });
  });

  it('never claims a cross-origin asset', () => {
    expect(cacheFor('/assets/workspace-E2XKQWuZ.js', false)).toBe('network');
  });

  // Workbox generates `sw.js` by *stringifying* these callbacks, so a predicate
  // that closes over anything — a helper, an imported constant — is emitted as
  // a bare identifier that does not exist in the worker, and every route it
  // guards throws. Recompiling each arrow from its own source into global scope
  // reproduces that exactly: a free identifier becomes a ReferenceError here
  // for the same reason it would there.
  it('uses predicates that close over nothing, as the generated worker requires', () => {
    const url = new URL('/assets/workspace-E2XKQWuZ.js', ORIGIN);
    const broken = RUNTIME_CACHING.filter((rule) => {
      if (typeof rule.urlPattern !== 'function') {
        return false;
      }
      const asWorkboxWillEmitIt: RouteMatch = new Function(
        `return (${rule.urlPattern.toString()})`,
      )();
      try {
        asWorkboxWillEmitIt(matchOptions(url, true, 'cors'));
        return false;
      } catch {
        return true;
      }
    }).map((rule) => rule.options?.cacheName ?? 'unnamed');

    expect(broken).toEqual([]);
  });
});
