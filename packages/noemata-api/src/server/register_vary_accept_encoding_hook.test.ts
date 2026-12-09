import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerVaryAcceptEncodingHook } from './register_vary_accept_encoding_hook.ts';

describe('registerVaryAcceptEncodingHook', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('sets Vary: accept-encoding when the response has no Vary header', async () => {
    app = Fastify();
    registerVaryAcceptEncodingHook(app);
    app.get('/', async () => ({ ok: true }));

    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.headers.vary).toBe('accept-encoding');
  });

  it('appends accept-encoding to an existing Vary header', async () => {
    app = Fastify();
    registerVaryAcceptEncodingHook(app);
    app.get('/', async (_request, reply) => {
      reply.header('vary', 'Origin');
      return { ok: true };
    });

    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.headers.vary).toBe('Origin, accept-encoding');
  });

  it('does not duplicate Accept-Encoding when already present', async () => {
    app = Fastify();
    registerVaryAcceptEncodingHook(app);
    app.get('/', async (_request, reply) => {
      reply.header('vary', 'Origin, Accept-Encoding');
      return { ok: true };
    });

    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.headers.vary).toBe('Origin, Accept-Encoding');
  });

  it('matches Accept-Encoding case-insensitively', async () => {
    app = Fastify();
    registerVaryAcceptEncodingHook(app);
    app.get('/', async (_request, reply) => {
      reply.header('vary', 'origin, accept-encoding');
      return { ok: true };
    });

    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.headers.vary).toBe('origin, accept-encoding');
  });

  it('leaves Vary: * untouched (already maximally restrictive)', async () => {
    app = Fastify();
    registerVaryAcceptEncodingHook(app);
    app.get('/', async (_request, reply) => {
      reply.header('vary', '*');
      return { ok: true };
    });

    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.headers.vary).toBe('*');
  });
});
