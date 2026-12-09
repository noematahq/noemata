/* eslint-disable @typescript-eslint/no-unused-vars */
import type * as Fastify from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import type { FastifyRequestType, ResolveFastifyRequestType } from 'fastify/types/type-provider.js';
import type { SessionUser } from '@noemata/deployment/auth/request_identity.ts';
import type { EmptyObject } from '@noemata/std-types/empty_object.ts';

export type ExtendTypeProviderWithRequestContext<
  TTypeProvider extends Fastify.FastifyTypeProvider,
  TAddedContext,
> = Omit<TTypeProvider, 'requestContext'> & {
  requestContext: (TTypeProvider['requestContext'] extends EmptyObject
    ? TTypeProvider['requestContext']
    : {}) &
    (TAddedContext extends EmptyObject ? TAddedContext : {});
};

export type WithRequestContextPlugin<TRequestContextOutput, TRequestContextInput = EmptyObject> = (<
  TRawServer extends Fastify.RawServerBase,
  TRawRequest extends Fastify.RawRequestDefaultExpression<TRawServer>,
  TRawReply extends Fastify.RawReplyDefaultExpression<TRawServer>,
  TTypeProvider extends Fastify.FastifyTypeProvider & { requestContext: TRequestContextInput },
>(
  instance: Fastify.FastifyInstance<
    TRawServer,
    TRawRequest,
    TRawReply,
    Fastify.FastifyBaseLogger,
    TTypeProvider & { requestContext: TRequestContextOutput }
  >,
) => Fastify.FastifyInstance<
  TRawServer,
  TRawRequest,
  TRawReply,
  Fastify.FastifyBaseLogger,
  TTypeProvider & { requestContext: TRequestContextOutput }
>) & {
  _I?: TRequestContextInput;
  _O?: TRequestContextOutput;
};

declare module 'fastify' {
  interface Session {
    user: SessionUser;
    expires_at: number;
  }

  interface FastifyTypeProvider {
    requestContext: EmptyObject;
  }

  interface FastifyRequest<
    RouteGeneric extends Fastify.RouteGenericInterface = Fastify.RouteGenericInterface,
    RawServer extends Fastify.RawServerBase = Fastify.RawServerDefault,
    RawRequest extends Fastify.RawRequestDefaultExpression<RawServer> =
      Fastify.RawRequestDefaultExpression<RawServer>,
    SchemaCompiler extends Fastify.FastifySchema = Fastify.FastifySchema,
    TypeProvider extends FastifyTypeProvider = Fastify.FastifyTypeProviderDefault,
    ContextConfig = Fastify.ContextConfigDefault,
    Logger extends Fastify.FastifyBaseLogger = Fastify.FastifyBaseLogger,
    RequestType extends FastifyRequestType = ResolveFastifyRequestType<
      TypeProvider,
      SchemaCompiler,
      RouteGeneric
    >,
  > {
    context: TypeProvider['requestContext'];
  }
}

declare module 'fastify' {
  interface FastifyInstance<
    RawServer extends Fastify.RawServerBase = Fastify.RawServerDefault,
    RawRequest extends Fastify.RawRequestDefaultExpression<RawServer> =
      Fastify.RawRequestDefaultExpression<RawServer>,
    RawReply extends Fastify.RawReplyDefaultExpression<RawServer> =
      Fastify.RawReplyDefaultExpression<RawServer>,
    Logger extends Fastify.FastifyBaseLogger = Fastify.FastifyBaseLogger,
    TypeProvider extends FastifyTypeProvider = FastifyTypeProvider,
  > {
    withRequestContext(
      cb: (
        instance: FastifyInstance<RawServer, RawRequest, RawReply, Logger, TypeProvider>,
      ) => FastifyInstance<RawServer, RawRequest, RawReply, Logger, TypeProvider>,
    ): FastifyInstance<RawServer, RawRequest, RawReply, Logger, TypeProvider> &
      PromiseLike<undefined>;
    withRequestContext<TWithRequestPlugin extends WithRequestContextPlugin<any>>(
      plugin: TWithRequestPlugin,
    ): FastifyInstance<
      RawServer,
      RawRequest,
      RawReply,
      Logger,
      ExtendTypeProviderWithRequestContext<
        TypeProvider,
        TWithRequestPlugin extends WithRequestContextPlugin<infer TOutput> ? TOutput : {}
      >
    > &
      PromiseLike<undefined>;
    registerWithRequestContext<T>(
      cb: (instance: FastifyInstance<RawServer, RawRequest, RawReply, Logger, TypeProvider>) => T,
    ): T;
    registerWithRequestContext<TWithRequestPlugin extends WithRequestContextPlugin<any>>(
      plugin: TWithRequestPlugin,
    ): ReturnType<TWithRequestPlugin>;
  }
}

const fastifyRequestContextPluginImpl: Fastify.FastifyPluginAsync = async (fastify) => {
  fastify.decorateRequest('context');
  fastify.addHook('onRequest', (request, _reply, done) => {
    request.context ??= {};
    done();
  });

  fastify.decorate('withRequestContext', function (this: Fastify.FastifyInstance, plugin: any) {
    return plugin(this);
  });

  fastify.decorate(
    'registerWithRequestContext',
    function (this: Fastify.FastifyInstance, plugin: any) {
      return this.register(plugin);
    },
  );
};

export const FastifyRequestContextPlugin = fastifyPlugin(fastifyRequestContextPluginImpl, {
  name: 'fastify-request-context',
  fastify: '5.x',
});
