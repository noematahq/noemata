import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import FastifyStatic from '@fastify/static';
import type { AssetServer } from './asset_server.ts';

/** Where `vite build` writes the client bundle, relative to the app root. */
const CLIENT_DIR = '.build/client';

/** Hashed, immutable build output — one wildcard route covers the whole tree. */
const ASSETS_PREFIX = '/assets/';

/**
 * How long a hashed asset may be reused without asking.
 *
 * Every filename under `/assets/` carries a content hash, so a changed file is
 * a changed URL and a cached copy can never be stale. Served without this,
 * `@fastify/static` defaults to `max-age=0`, which makes a returning browser
 * revalidate every asset — measured at 48 round trips for one dashboard, each
 * answered with an empty 304. The transfer saving is real either way, but a
 * revalidated response also loses V8's compiled-code cache: the same page
 * recompiled 626ms of JavaScript on a repeat visit where products serving
 * `immutable` recompiled almost none.
 *
 * A year, which is the convention and the practical maximum browsers honour.
 */
const HASHED_ASSET_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * The one content-hashed file the build emits outside `/assets/`.
 *
 * `vite-plugin-pwa` writes the Workbox runtime next to `sw.js`, which reaches it
 * with `importScripts()`. Its name carries a hash like everything under
 * `/assets/`, so it earns the same policy — and unlike a `fetch`+`eval` shape,
 * an `importScripts()` target does get a V8 code cache, which a revalidating
 * response would throw away on every visit.
 */
const HASHED_ROOT_FILE = /^workbox-[0-9a-f]+\.js$/;

/** `Cache-Control` for a file whose name changes whenever its bytes do. */
const IMMUTABLE_CACHE_CONTROL = `public, max-age=${HASHED_ASSET_MAX_AGE_MS / 1000}, immutable`;

/**
 * Serves the prebuilt client from disk. It is the production counterpart to
 * `vite_asset_server.ts`, and the only asset server in the server bundle.
 *
 * The two registrations follow the layout that `vite build` emits:
 * - `/assets/*` serves the hashed bundle output through one wildcard route.
 * - Every other file at the root (service worker, icons, PWA manifest) gets a
 *   route of its own, so the API server can register the `*` catch-all that
 *   serves client-routed URLs.
 *
 * `index.html` is not served as a static file. Every page goes through
 * {@link AssetServer.appShell}, so `sendPage` can add the page's bootstrap
 * `<script>`.
 *
 * @throws when the client build is missing. Without the check, the server
 *   would start and answer every request with a 404.
 */
export async function createStaticAssetServer(appRoot: string): Promise<AssetServer> {
  const clientDir = resolve(appRoot, CLIENT_DIR);
  const shell = await readFile(resolve(clientDir, 'index.html'), 'utf8').catch((cause: unknown) => {
    throw new Error(
      `Production build not found at ${clientDir}. Run \`pnpm --filter @noemata/noemata-app build\` first.`,
      { cause },
    );
  });

  return {
    appShell: async () => shell,
    async register(root) {
      await root.register(async (scope) => {
        await scope.register(FastifyStatic, {
          root: resolve(clientDir, 'assets'),
          prefix: ASSETS_PREFIX,
          preCompressed: true,
          maxAge: HASHED_ASSET_MAX_AGE_MS,
          immutable: true,
        });
      });
      await root.register(async (scope) => {
        // `@fastify/static`'s own `setHeaders` cannot do this: it writes to the
        // raw response before the plugin applies `send`'s headers over the top,
        // so a `Cache-Control` set there is discarded. An `onSend` hook in the
        // same encapsulated scope runs after, and only sees this scope's routes.
        scope.addHook('onSend', async (request, reply, payload) => {
          if (HASHED_ROOT_FILE.test(basename(request.url.split('?')[0] ?? ''))) {
            reply.header('cache-control', IMMUTABLE_CACHE_CONTROL);
          }
          return payload;
        });
        await scope.register(FastifyStatic, {
          root: clientDir,
          prefix: '/',
          preCompressed: true,
          // No directory index and no `*` route: both would shadow the API
          // server's catch-all, which is what turns a client route into the
          // shell. `wildcard: false` registers one route per file instead —
          // bounded here to the root-level files, since `assets/` is already
          // served above.
          // Deliberately left on the default `max-age=0`: these filenames are
          // NOT hashed. The service worker especially must revalidate — caching
          // `sw.js` for a year would pin a browser to a superseded worker with
          // no way to reach the new one. The hook above lifts the one hashed
          // file back out of that policy.
          index: false,
          wildcard: false,
          globIgnore: ['assets/**'],
          allowedPath: (path) => path !== '/index.html',
        });
      });
    },
  };
}
