import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { BOOTSTRAP_DATA_KEY, type BootstrapData } from '../../shared/bootstrap/bootstrap_data.ts';
import { bootstrapScript, sendPage } from './send_page.ts';

const SHELL =
  '<html><head><script type="module" src="/main.js"></script></head><body><div>Loading</div></body></html>';
const DATA: BootstrapData = { user_id: 'u1' };

describe('sendPage', () => {
  it('sends the shell before the bootstrap data resolves, then the data and the rest', async () => {
    const bootstrap = Promise.withResolvers<BootstrapData>();
    const app = Fastify();
    app.get('/', (_request, reply) => sendPage(reply, SHELL, bootstrap.promise));
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/`);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const first = decoder.decode((await reader.read()).value);
      bootstrap.resolve(DATA);
      let rest = '';
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        rest += decoder.decode(chunk.value);
      }
      expect({
        type: response.headers.get('content-type'),
        cacheControl: response.headers.get('cache-control'),
        contentSecurityPolicy: response.headers.get('content-security-policy'),
        frameOptions: response.headers.get('x-frame-options'),
        first,
        rest,
      }).toEqual({
        type: 'text/html; charset=utf-8',
        cacheControl: 'no-store',
        contentSecurityPolicy: "frame-ancestors 'self'",
        frameOptions: 'SAMEORIGIN',
        first:
          '<html><head><script type="module" src="/main.js"></script></head><body><div>Loading</div>',
        rest: `${bootstrapScript(DATA)}</body></html>`,
      });
    } finally {
      await app.close();
    }
  });
});

describe('bootstrapScript', () => {
  it('escapes markup in the data, so a value cannot close the script', () => {
    const script = bootstrapScript({ user_id: '</script><script>alert(1)</script>' });
    expect(script).toBe(
      `<script>window.${BOOTSTRAP_DATA_KEY}={"user_id":"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e"}</script>`,
    );
  });
});
