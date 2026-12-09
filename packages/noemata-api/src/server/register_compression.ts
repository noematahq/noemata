import { constants as zlibConstants } from 'node:zlib';
import FastifyCompress from '@fastify/compress';
import type { FastifyInstance } from 'fastify';
import type { ServerConfig } from '@noemata/app-config/config/api/server_config.ts';

/**
 * Compresses dynamically generated responses: API JSON (`/internal/**`), the
 * ClickHouse proxy, and the app-shell HTML. These are the only bodies the
 * service worker never caches, so they cross the network on every load.
 *
 * Static assets under `/assets` are already served pre-compressed by
 * `@fastify/static` (`preCompressed`), so they reach this plugin carrying a
 * `Content-Encoding` and are left untouched rather than compressed twice.
 *
 * `text/event-stream` is excluded by the plugin's default compressible-type
 * test, which keeps the SSE routes (working-directory changes, agent prompt)
 * unbuffered — compressing them would hold events in the zlib window until a
 * flush and stall the stream.
 *
 * Skipped entirely when `api.server.compression` is `false` — a deployment that
 * compresses at the edge would otherwise pay for it twice (see ServerConfig).
 *
 * Must be awaited before any route is added: the plugin installs its per-route
 * `onSend` through an `onRoute` hook, which only observes routes registered
 * after it. `register` alone defers the plugin to `ready()`, while `.get()`
 * fires `onRoute` synchronously — so without the await, directly-registered
 * routes (the app-shell HTML) would slip past uncompressed.
 */
export async function registerCompression(
  app: FastifyInstance,
  server: Pick<ServerConfig, 'compression'>,
): Promise<void> {
  if (server.compression === false) {
    return;
  }
  await app.register(FastifyCompress, {
    // Server preference order; mirrors the `.br`/`.gz` variants the build
    // emits for static assets, so both paths negotiate the same two encodings.
    // Brotli first because at these qualities it beats gzip on both axes:
    // against a 3.9 MB Arrow result, `br` q5 shipped 459 KB for the same CPU
    // gzip:6 spent shipping 732 KB. gzip stays for clients that don't accept
    // brotli — Node's `fetch` sends `accept-encoding: gzip, deflate`.
    encodings: ['br', 'gzip'],
    brotliOptions: {
      params: {
        // The plugin defaults to 4, tuned for text. Query results are wide
        // Arrow buffers, and 4 is below the quality where brotli's longer
        // backward references start finding the columnar redundancy: measured
        // over live result shapes, q5 shipped 5-30% fewer bytes than q4 (30% on
        // a 3.9 MB span table) for 20-75% more compression CPU, which runs on
        // the libuv threadpool rather than the event loop — eight concurrent
        // worst-case responses moved max loop lag by ~0 ms. q6 buys under 1%
        // more for another 20-40%, so 5 is where the curve flattens.
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      },
    },
  });
}
