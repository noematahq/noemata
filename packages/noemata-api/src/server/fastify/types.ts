import type { FastifyRequest, FastifySchema, RouteShorthandOptions } from 'fastify';
import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import type { Schema } from '@noemata/tinyschema';
import type {
  ExtractParams,
  ExtractRequestBody,
  OpenAPIHttpMethod,
  OpenAPIObject,
  OpenAPIOperationObject,
  OpenAPIParameterObject,
  OpenAPIResponsesObject,
  OperationAt,
  PathsWithMethod,
} from '@noemata/tinyschema/oats';
import type { Response, ResponseFactory } from './response.ts';

export interface FastifyAPISchema extends FastifySchema {
  /** The operation's `application/json` request body schema. */
  body?: Schema;
  response?: OpenAPIResponsesObject;
  headers?: OpenAPIParameterObject[];
  query?: OpenAPIParameterObject[];
  params?: OpenAPIParameterObject[];
}

type FastifyAPIRequest<
  TContext = EmptyObject,
  TParams extends { path: any; query: any; body: any } = {
    path: unknown;
    query: unknown;
    body: unknown;
  },
> = FastifyRequest & { params: TParams; context: TContext };

type ShortHandMethod = OpenAPIHttpMethod;

export type OperationAtDefined<
  TSpec extends OpenAPIObject,
  P extends string,
  M extends ShortHandMethod,
> = Extract<NonNullable<OperationAt<TSpec, P, M>>, OpenAPIOperationObject>;

type MaybePromise<T> = Promise<T> | T;

type OperationPathParams<TOperation extends OpenAPIOperationObject> =
  ExtractParams<TOperation> extends { path: infer P } ? P : EmptyObject;

type OperationQueryParams<TOperation extends OpenAPIOperationObject> =
  ExtractParams<TOperation> extends { query?: infer Q } ? NonNullable<Q> : EmptyObject;

type OperationBody<TOperation extends OpenAPIOperationObject> =
  ExtractRequestBody<TOperation> extends never ? unknown : ExtractRequestBody<TOperation>;

type FastifyRequestFromOperation<
  TOperation extends OpenAPIOperationObject,
  TContext = EmptyObject,
> = FastifyAPIRequest<
  TContext,
  {
    path: OperationPathParams<TOperation>;
    query: OperationQueryParams<TOperation>;
    body: OperationBody<TOperation>;
  }
>;

type FastifyResponseFromOperation<TOperation extends OpenAPIOperationObject> = ResponseFactory<
  TOperation['responses']
>;

export type RouteHandlerFromOperation<
  TOperation extends OpenAPIOperationObject,
  TContext = EmptyObject,
> = (
  request: FastifyRequestFromOperation<TOperation, TContext>,
  response: FastifyResponseFromOperation<TOperation>,
) => MaybePromise<Response<any, any, any>>;

/**
 * Route options forwarded by `createAPIFromSchema` alongside `spec`.
 * `schema` is excluded because the API derives it from `spec`.
 * `compress` and `decompress` are declared structurally to avoid depending on
 * the `@fastify/compress` type augmentation.
 */
export type ForwardedRouteOptions = Pick<RouteShorthandOptions, 'config'> & {
  compress?: false;
  decompress?: false;
};

type ShorthandRouteOptsFromOperation<TOperation extends OpenAPIOperationObject> = {
  /**
   * OpenAPI operation spec for this route. It must match the API's method and path.
   */
  spec: TOperation;
} & ForwardedRouteOptions;

type ShorthandRouteMethod<
  TOpenAPIObject extends OpenAPIObject,
  M extends ShortHandMethod,
  TContext = EmptyObject,
> = {
  <P extends PathsWithMethod<TOpenAPIObject, M>>(
    path: P,
    opts: ShorthandRouteOptsFromOperation<OperationAtDefined<TOpenAPIObject, P, M>>,
    handler: RouteHandlerFromOperation<OperationAtDefined<TOpenAPIObject, P, M>, TContext>,
  ): FastifyAPI<TOpenAPIObject, TContext>;
};

export type FastifyAPI<TOpenAPIObject extends OpenAPIObject, TContext = EmptyObject> = {
  [key in ShortHandMethod]: ShorthandRouteMethod<TOpenAPIObject, key, TContext>;
};

export type FastifyAPIRequestOf<T extends FastifyAPI<any, any>> =
  T extends FastifyAPI<infer U, infer V>
    ? U extends OpenAPIObject
      ? FastifyAPIRequest<V>
      : never
    : never;
