import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyTypeProvider,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerBase,
  RouteShorthandMethod,
} from 'fastify';
import type {
  OpenAPIHttpMethod,
  OpenAPIObject,
  OpenAPIOperationObject,
} from '@noemata/tinyschema/oats';
import type { Schema } from '@noemata/tinyschema';
import type { TypeProvider } from './fastify_type_provider.ts';
import { SchemaValidatorCompiler } from './fastify_type_provider.ts';
import { ResponseFactory } from './response.ts';
import type {
  FastifyAPI,
  FastifyAPISchema,
  ForwardedRouteOptions,
  OperationAtDefined,
  RouteHandlerFromOperation,
} from './types.ts';

/**
 * Return the JSON request-body schema for Fastify validation. Fastify applies
 * this schema regardless of content type. Other media types can describe raw
 * bodies and may not match the parsed `Buffer` value.
 */
function getBodySchema(spec: OpenAPIOperationObject): Schema | undefined {
  return spec.requestBody?.content?.['application/json']?.schema;
}

function getFastifySchemaFromOperationSpec(spec: OpenAPIOperationObject): FastifyAPISchema {
  const body = getBodySchema(spec);
  return {
    // Omit `body` when no schema exists; Fastify warns about an undefined schema.
    ...(body ? { body } : {}),
    response: spec.responses ?? {},
    headers: spec.parameters?.filter((param) => param.in === 'header') ?? [],
    query: spec.parameters?.filter((param) => param.in === 'query') ?? [],
    params: spec.parameters?.filter((param) => param.in === 'path') ?? [],
  };
}

export function createAPIFromSchema<TOpenAPIObject extends OpenAPIObject>(): <
  TRawServer extends RawServerBase,
  TRawRequest extends RawRequestDefaultExpression<TRawServer>,
  TRawReply extends RawReplyDefaultExpression<TRawServer>,
  TLogger extends FastifyBaseLogger,
  TTypeProvider extends FastifyTypeProvider,
>(
  instance: FastifyInstance<TRawServer, TRawRequest, TRawReply, TLogger, TTypeProvider>,
) => FastifyAPI<TOpenAPIObject, TTypeProvider['requestContext']> {
  return (instance) => {
    const server = instance
      .setValidatorCompiler(SchemaValidatorCompiler)
      .withTypeProvider<TypeProvider>();

    const api: FastifyAPI<TOpenAPIObject> = {
      get: getDecoratedMethod('get'),
      delete: getDecoratedMethod('delete'),
      head: getDecoratedMethod('head'),
      options: getDecoratedMethod('options'),
      patch: getDecoratedMethod('patch'),
      post: getDecoratedMethod('post'),
      put: getDecoratedMethod('put'),
      trace: getDecoratedMethod('trace'),
    };

    function getDecoratedMethod<TMethod extends OpenAPIHttpMethod>(method: TMethod) {
      return <P extends string>(
        path: P,
        opts: { spec: OpenAPIOperationObject } & ForwardedRouteOptions,
        handler: RouteHandlerFromOperation<
          OperationAtDefined<TOpenAPIObject, P, TMethod>,
          TypeProvider
        >,
      ) => {
        const original = server[method].bind(server) as unknown as RouteShorthandMethod;

        const { spec, ...options } = opts;

        const schema = getFastifySchemaFromOperationSpec(spec);

        const fastifyPath = path.replaceAll(/{(\w+)}/g, ':$1');

        original(fastifyPath, { ...options, schema }, async (request, reply) => {
          request.params = {
            path: request.params,
            body: request.body,
            query: request.query,
          };
          const response = await handler(request as any, new ResponseFactory(reply));
          return response.unwrap();
        });

        return api;
      };
    }

    return api;
  };
}
