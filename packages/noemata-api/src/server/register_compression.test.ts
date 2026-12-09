import { Readable } from 'node:stream';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ARROW_STREAM_CONTENT_TYPE } from '@noemata/clickhouse/shared/db/result_transport.ts';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { BOOTSTRAP_DATA_KEY } from '../shared/bootstrap/bootstrap_data.ts';
import { createPageBootstrap } from './bootstrap/page_bootstrap.ts';
import { sendPage } from './bootstrap/send_page.ts';
import { registerCompression } from './register_compression.ts';
import { registerVaryAcceptEncodingHook } from './register_vary_accept_encoding_hook.ts';

/** Comfortably above the plugin's 1 KB threshold, and highly compressible. */
const LARGE_JSON = Array.from({ length: 200 }, (_, index) => ({
  path: `@frames/@noemata/docs/page_${index}.md`,
  revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
}));

const BOOTSTRAP_CONFIG: AppConfig = {
  ...testAppSingleTenantConfig,
  db: {
    clickhouse: {
      hosts: 'http://ch.test:8123',
      instance_identity: TEST_INSTANCE_IDENTITY,
    },
  },
};
const pageBootstrap = createPageBootstrap(BOOTSTRAP_CONFIG, { otlpProxyEnabled: false });

/** Stands in for a ClickHouse result body, streamed through the proxy route. */
const PROXY_BODY = Buffer.from(
  Array.from({ length: 300 }, (_, index) => `{"service":"checkout","count":${index}}\n`).join(''),
);

/**
 * Registers compression and the routes in the order that `createAPIServer`
 * uses. Compression comes first, because it hooks `onRoute` and so applies
 * only to routes registered after it. The page route turns compression off,
 * as the page routes of `createAPIServer` do.
 */
async function buildApp(compression = true) {
  const app = Fastify();

  await registerCompression(app, { compression });

  app
    // The real API routes live inside an encapsulated, prefixed `register`,
    // which is a child context created after the plugin booted — it must
    // inherit the `onRoute` hook.
    .register(
      (instance, _opts, done) => {
        instance.get('/internal/working_directory/layers/read', async (_request, reply) => {
          return reply.status(200).type('application/json').send(LARGE_JSON);
        });
        done();
      },
      { prefix: '/t/:tenantId/n/:namespaceId' },
    )
    .get('/internal/tiny', async (_request, reply) => {
      return reply.status(200).type('application/json').send({ ok: true });
    })
    .get('/internal/working_directory/changes', async (_request, reply) => {
      return reply
        .status(200)
        .type('text/event-stream')
        .header('cache-control', 'no-cache, no-transform')
        .send(Readable.from(['data: {"change":"created"}\n\n']));
    })
    .get('/internal/db/clickhouse/_proxy', async (_request, reply) => {
      // The proxy forwards ClickHouse's body as a stream, under the content
      // type ClickHouse gave it. Streams skip the byte threshold entirely, so
      // this path is compressed on every call.
      return reply
        .status(200)
        .type(ARROW_STREAM_CONTENT_TYPE)
        .send(Readable.from([PROXY_BODY.subarray(0, 900), PROXY_BODY.subarray(900)]));
    })
    .get('/assets/precompressed.js', async (_request, reply) => {
      // Stands in for `@fastify/static`'s `preCompressed`: a body that already
      // carries its encoding must not be compressed a second time.
      return reply
        .status(200)
        .type('application/javascript')
        .header('content-encoding', 'br')
        .send(Buffer.from('already-brotli-encoded-bytes'.repeat(200)));
    })
    .get('/', { compress: false }, async (request, reply) =>
      sendPage(
        reply,
        `<html><head><title>Noemata</title></head><body>${'x'.repeat(2000)}</body></html>`,
        Promise.resolve(pageBootstrap(request.raw, null)),
      ),
    );

  // Mirrors `start.ts`: the global hook covers the pre-compressed static
  // assets, which the compression plugin skips (and so never adds `Vary` to).
  registerVaryAcceptEncodingHook(app);

  return app;
}

async function get(url: string, acceptEncoding: string, compression = true) {
  const app = await buildApp(compression);
  try {
    return await app.inject({ method: 'GET', url, headers: { 'accept-encoding': acceptEncoding } });
  } finally {
    await app.close();
  }
}

describe('dynamic response compression', () => {
  it('brotli-compresses API JSON, preserving the payload', async () => {
    const response = await get(
      '/t/acme/n/default/internal/working_directory/layers/read',
      'br, gzip',
    );

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-encoding']).toBe('br');
    expect(response.headers.vary).toMatch(/\baccept-encoding\b/i);
    expect(JSON.parse(brotliDecompressSync(response.rawPayload).toString())).toEqual(LARGE_JSON);
  });

  it('falls back to gzip when brotli is not accepted', async () => {
    const response = await get('/t/acme/n/default/internal/working_directory/layers/read', 'gzip');

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(response.rawPayload).toString())).toEqual(LARGE_JSON);
  });

  it('sends identity when no encoding is accepted', async () => {
    const response = await get(
      '/t/acme/n/default/internal/working_directory/layers/read',
      'identity',
    );

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.json()).toEqual(LARGE_JSON);
  });

  it('advertises Accept-Encoding in Vary exactly once', async () => {
    // The global hook and the compression plugin both maintain `Vary`. The
    // plugin deduplicates case-sensitively, so a title-cased token from the
    // hook would ship as `Accept-Encoding, accept-encoding`.
    const response = await get(
      '/t/acme/n/default/internal/working_directory/layers/read',
      'br, gzip',
    );

    const tokens = String(response.headers.vary)
      .split(',')
      .map((token) => token.trim().toLowerCase());
    expect(tokens.filter((token) => token === 'accept-encoding')).toHaveLength(1);
  });

  it('sends everything identity when compression is turned off', async () => {
    // The opt-out for deployments that compress at the edge. The body must
    // still arrive intact — only the encoding goes away.
    const response = await get(
      '/t/acme/n/default/internal/working_directory/layers/read',
      'br, gzip',
      false,
    );

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.json()).toEqual(LARGE_JSON);
  });

  it('leaves sub-threshold responses uncompressed', async () => {
    const response = await get('/internal/tiny', 'br, gzip');

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.json()).toEqual({ ok: true });
  });

  it('does not compress SSE, which would stall the stream', async () => {
    const response = await get('/internal/working_directory/changes', 'br, gzip');

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body).toBe('data: {"change":"created"}\n\n');
  });

  it('compresses the streamed ClickHouse proxy body intact', async () => {
    const response = await get('/internal/db/clickhouse/_proxy', 'br, gzip');

    // The server half of the contract in `result_transport.ts`: results are
    // requested unframed precisely because this hop codes them, so the type
    // ClickHouse labels them with has to be one this plugin compresses.
    expect(response.headers['content-encoding']).toBe('br');
    // A multi-chunk stream must reassemble byte-for-byte: a truncated or
    // mis-framed body here would surface as a corrupt query result.
    expect(brotliDecompressSync(response.rawPayload).equals(PROXY_BODY)).toBe(true);
  });

  it('does not re-compress an already-encoded static asset', async () => {
    const response = await get('/assets/precompressed.js', 'br, gzip');

    expect(response.headers['content-encoding']).toBe('br');
    expect(response.rawPayload.toString()).toBe('already-brotli-encoded-bytes'.repeat(200));
  });

  it.each([true, false])(
    'sends a page and its bootstrap data uncompressed when compression is %s',
    async (compression) => {
      const response = await get('/', 'br, gzip', compression);

      // A compressor would buffer the streamed shell until the page ends.
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.body).toContain(`<script>window.${BOOTSTRAP_DATA_KEY}=`);
      expect(response.body.endsWith('</body></html>')).toBe(true);
    },
  );
});
