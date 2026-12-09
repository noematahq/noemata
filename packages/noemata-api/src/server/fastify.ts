import type * as _FastifySecureSession from '@fastify/secure-session';

declare module 'fastify' {
  interface FastifyRequest {
    statelessSession?: _FastifySecureSession.Session;
  }
}
