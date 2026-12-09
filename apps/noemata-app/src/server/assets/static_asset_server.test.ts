import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerVaryAcceptEncodingHook } from '@noemata/noemata-api/register_vary_accept_encoding_hook.ts';
import { shouldServeAppShell } from '@noemata/noemata-api/api/app_shell_fallback.ts';
import { sendPage } from '@noemata/noemata-api/bootstrap/send_page.ts';
import { createStaticAssetServer } from './static_asset_server.ts';

const APP_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const CLIENT_DIR = resolve(APP_ROOT, '.build/client');

// Find an asset URL that has both `.br` and `.gz` siblings — the build's
// compression plugin skips files under its 1 KB threshold, so the first
// `<script>` in index.html may not be compressed. Picking the matching
// asset deterministically also makes the assertions about variant selection
// meaningful.
function findCompressedAssetUrl(): string | undefined {
  const indexHtml = resolve(CLIENT_DIR, 'index.html');
  if (!existsSync(indexHtml)) {
    return undefined;
  }
  const html = readFileSync(indexHtml, 'utf-8');
  const candidates = [...html.matchAll(/\/assets\/[^"' )]+\.js/g)].map((m) => m[0]);
  return candidates.find((urlPath) => {
    const filePath = resolve(CLIENT_DIR, urlPath.slice(1));
    return existsSync(`${filePath}.br`) && existsSync(`${filePath}.gz`);
  });
}

const compressedAssetUrl = findCompressedAssetUrl();

describe.skipIf(compressedAssetUrl === undefined)('static asset serving', () => {
  const assetUrl = compressedAssetUrl as string;

  /**
   * The production wiring, minus the API: the asset server plus the catch-all
   * that turns a client-routed URL into the shell (see `createAPIServer`).
   */
  async function buildApp(): Promise<FastifyInstance> {
    const app = Fastify();
    registerVaryAcceptEncodingHook(app);
    const assets = await createStaticAssetServer(APP_ROOT);
    app.get('*', async (request, reply) => {
      const url = request.url ?? '/';
      const pathname = url.split('?')[0] ?? '/';
      return shouldServeAppShell(pathname)
        ? sendPage(reply, await assets.appShell(url), Promise.resolve({}))
        : reply.callNotFound();
    });
    await assets.register(app);
    return app;
  }

  async function withApp<T>(use: (app: FastifyInstance) => Promise<T>): Promise<T> {
    const app = await buildApp();
    try {
      return await use(app);
    } finally {
      await app.close();
    }
  }

  it('serves brotli to clients that accept br, with original Content-Type', async () => {
    const response = await withApp((app) =>
      app.inject({ method: 'GET', url: assetUrl, headers: { 'accept-encoding': 'br, gzip' } }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-encoding']).toBe('br');
    expect(response.headers['content-type']).toMatch(/javascript/);
    expect(response.headers.vary).toMatch(/\bAccept-Encoding\b/i);
  });

  it('falls back to gzip when brotli is not accepted', async () => {
    const response = await withApp((app) =>
      app.inject({ method: 'GET', url: assetUrl, headers: { 'accept-encoding': 'gzip' } }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-encoding']).toBe('gzip');
  });

  it('serves identity when no encoding is accepted', async () => {
    const response = await withApp((app) =>
      app.inject({ method: 'GET', url: assetUrl, headers: { 'accept-encoding': 'identity' } }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers.vary).toMatch(/\bAccept-Encoding\b/i);
  });

  it('serves root-level public files', async () => {
    const response = await withApp((app) => app.inject({ method: 'GET', url: '/favicon.svg' }));
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/svg/);
  });

  it('404s an asset that does not exist rather than serving the shell', async () => {
    const response = await withApp((app) =>
      app.inject({ method: 'GET', url: '/assets/does-not-exist-abcdef.js' }),
    );
    expect(response.statusCode).toBe(404);
  });

  // Every page goes through `appShell`, so `sendPage` can add the page's
  // bootstrap data. The shell therefore has no pre-compressed variant, and
  // `/index.html` is not served as a static file.
  it('serves the shell as HTML for client routes, uncompressed', async () => {
    const response = await withApp((app) =>
      app.inject({
        method: 'GET',
        url: '/@frames/docs/notes.md',
        headers: { 'accept-encoding': 'br, gzip' },
      }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/html/);
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body).toContain('<html');
  });

  // A hashed filename can never go stale, so a returning browser must be able to
  // reuse it without asking. Served on the default `max-age=0` it revalidates
  // every asset instead — measured at 48 empty 304s for one dashboard — and a
  // revalidated response also gives up V8's compiled-code cache, so the page
  // recompiles JavaScript it already compiled last visit.
  it('lets a browser reuse a hashed asset without revalidating', async () => {
    const response = await withApp((app) => app.inject({ method: 'GET', url: assetUrl }));
    expect(response.statusCode).toBe(200);
    const cacheControl = response.headers['cache-control'];
    expect(cacheControl).toContain('immutable');
    expect(cacheControl).toMatch(/max-age=\d{7,}/);
  });

  // The root-level files are NOT hashed, so they must keep revalidating. A
  // year-long cache on the service worker would pin a browser to a superseded
  // one with no route to the replacement.
  it('keeps unhashed root files revalidating, with a validator so it is a real 304', async () => {
    const response = await withApp((app) => app.inject({ method: 'GET', url: '/sw.js' }));
    if (response.statusCode !== 200) {
      return;
    }
    expect(response.headers['cache-control'] ?? '').not.toContain('immutable');
    expect(response.headers.etag ?? response.headers['last-modified']).toBeDefined();
  });

  // `workbox-<hash>.js` is content-hashed like everything under `/assets/`, but
  // vite-plugin-pwa writes it beside `sw.js`. Left on the root policy it
  // revalidates every visit and throws away the code cache V8 keeps for the
  // `importScripts()` target.
  it('serves the content-hashed Workbox runtime as immutable', async () => {
    const workbox = readdirSync(CLIENT_DIR).find((file) => /^workbox-[0-9a-f]+\.js$/.test(file));
    if (workbox === undefined) {
      return;
    }
    const response = await withApp((app) => app.inject({ method: 'GET', url: `/${workbox}` }));
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('immutable');
  });

  // A page contains the auth context of the requesting user, so no browser or proxy may store it.
  it('forbids storing the app shell', async () => {
    const response = await withApp((app) =>
      app.inject({ method: 'GET', url: '/@frames/docs/notes.md' }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('does not serve index.html as a static file', async () => {
    const response = await withApp((app) => app.inject({ method: 'GET', url: '/index.html' }));
    expect(response.statusCode).toBe(404);
  });
});
