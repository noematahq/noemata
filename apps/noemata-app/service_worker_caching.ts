import type { VitePWAOptions } from 'vite-plugin-pwa';

// Derived from the plugin's own options rather than imported from
// `workbox-build`: that package is only a transitive dependency here, so a
// direct import resolves against a copy whose `RouteMatchCallbackOptions` is
// missing `sameOrigin`.
export type RuntimeCaching = NonNullable<
  NonNullable<VitePWAOptions['workbox']>['runtimeCaching']
>[number];

/**
 * What the generated service worker serves out of Cache Storage, and what it
 * lets through to the network. Precaching is configured separately
 * (`globPatterns` in `vite.config.ts`) and covers only the PWA icon shell.
 * Pages always come from the network, because each page contains the auth
 * context of the user who requested it.
 *
 * **Every `urlPattern` must be self-contained.** Workbox generates `sw.js` by
 * *stringifying* these callbacks, so a reference to anything outside the arrow
 * — a helper, an imported constant — is emitted as a bare identifier that does
 * not exist in the worker, and every route it guards throws at runtime. Factor
 * a predicate out for readability and the service worker silently stops
 * serving anything; `service_worker_caching.test.ts` recompiles each arrow
 * without its closure to catch that.
 */
export const RUNTIME_CACHING: RuntimeCaching[] = [
  {
    urlPattern: /\.woff2?$/,
    handler: 'CacheFirst',
    options: {
      cacheName: 'fonts',
      expiration: { maxEntries: 16 },
      cacheableResponse: { statuses: [0, 200] },
    },
  },
  {
    // Hashed, immutable build assets (JS/CSS chunks, the data-driven icon
    // chunk, images). Cached on first request — CacheFirst is safe because a
    // new build emits new filenames, so a stale hit is impossible.
    //
    // Cache-Storage-served JS is code-cached like anything else; the repeat-load
    // misses measured on this app track V8's ~1 KB eligibility floor (the 7
    // misses are exactly the 7 eager chunks under it), not the worker.
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/'),
    handler: 'CacheFirst',
    options: {
      cacheName: 'assets',
      expiration: { maxEntries: 300, purgeOnQuotaError: true },
      cacheableResponse: { statuses: [0, 200] },
    },
  },
];
