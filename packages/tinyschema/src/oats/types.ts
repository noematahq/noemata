import type { Simplify } from '@noemata/std-types/simplify.ts';
import type { ToNumber } from '@noemata/std-types/casts.ts';
import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import type { Schema } from '@noemata/tinyschema';

export type OpenAPIContentTypeJSON = 'application/json';
export type OpenAPIContentTypeStream = 'application/octet-stream';
export type OpenAPIContentTypeEventStream = 'text/event-stream';
/** An Arrow IPC stream, such as a table. */
export type OpenAPIContentTypeArrowStream = 'application/vnd.apache.arrow.stream';
export type OpenAPIContentTypeText = 'text/plain';
export type OpenAPIContentTypeMultipart = 'multipart/form-data';
export type OpenAPIContentTypeProtobuf = 'application/x-protobuf';
export type OpenAPIContentTypeImage = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
/** The media type range matching any content type at all. */
export type OpenAPIContentTypeAny = '*/*';
export type OpenAPIContentType =
  | OpenAPIContentTypeJSON
  | OpenAPIContentTypeStream
  | OpenAPIContentTypeEventStream
  | OpenAPIContentTypeArrowStream
  | OpenAPIContentTypeText
  | OpenAPIContentTypeMultipart
  | OpenAPIContentTypeProtobuf
  | OpenAPIContentTypeImage
  | OpenAPIContentTypeAny;

interface StaticParameters {
  path?: {
    [x: string]: string;
  };
  query?: {
    [x: string]: string;
  };
}

type RequiredKeys<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? never : K;
}[keyof T];

type ExtractByIn<T extends OpenAPIParameterObject[], In extends 'path' | 'query'> = T extends [
  infer First extends OpenAPIParameterObject,
  ...infer Rest extends OpenAPIParameterObject[],
]
  ? First['in'] extends In
    ? (In extends 'path'
        ? { [K in First['name']]: string }
        : First['required'] extends true
          ? { [K in First['name']]: string }
          : { [K in First['name']]?: string }) &
        ExtractByIn<Rest, In>
    : ExtractByIn<Rest, In>
  : EmptyObject;

type ParameterGroup<T, K extends string> = [keyof T] extends [never]
  ? EmptyObject
  : [RequiredKeys<T>] extends [never]
    ? { [P in K]?: Simplify<T> }
    : { [P in K]: Simplify<T> };

export type FromParameterObjects<T extends OpenAPIParameterObject[]> = Simplify<
  ParameterGroup<ExtractByIn<T, 'path'>, 'path'> & ParameterGroup<ExtractByIn<T, 'query'>, 'query'>
>;

export interface OpenAPIOperationObject {
  tags?: string[];
  summary?: string;
  description?: string;
  responses?: OpenAPIResponsesObject;
  requestBody?: OpenAPIRequestBodyObject;
  deprecated?: boolean;
  parameters?: OpenAPIParameterObject[];
  _P?: StaticParameters;
}

export interface OpenAPIMediaTypeObject {
  schema?: Schema;
  _T?: unknown;
}

export interface OpenAPIMediaTypeInput {
  schema?: Schema;
}

/** Returns the media type's inferred `_T`; `schema` is used at runtime. */
export type InferMediaType<T extends OpenAPIMediaTypeInput> =
  T['schema'] extends Schema<infer U> ? { _T: U } : { _T: unknown };

export interface OpenAPIRequestBodyObject {
  description?: string;
  content?: {
    [TK in OpenAPIContentType]?: OpenAPIMediaTypeObject;
  };
  required?: boolean;
}

interface OpenAPIHeaderObject {
  description?: string;
  required?: boolean;
  deprecated?: boolean;
}

interface OpenAPIHeadersObject {
  [name: string]: OpenAPIHeaderObject;
}

export interface OpenAPIResponseObject {
  description?: string;
  headers?: OpenAPIHeadersObject;
  content?: Record<string, OpenAPIMediaTypeObject>;
}

export interface OpenAPIResponsesObject {
  [statusCode: string]: OpenAPIResponseObject;
}

export interface OpenAPIParameterObject {
  name: string;
  in: 'query' | 'header' | 'path' | 'cookie';
  description?: string;
  required?: boolean;
}

export type OpenAPIPathItemObject = {
  summary?: string;
  description?: string;
  get?: OpenAPIOperationObject;
  put?: OpenAPIOperationObject;
  post?: OpenAPIOperationObject;
  delete?: OpenAPIOperationObject;
  options?: OpenAPIOperationObject;
  head?: OpenAPIOperationObject;
  patch?: OpenAPIOperationObject;
  trace?: OpenAPIOperationObject;
};

export interface OpenAPIPathsObject {
  [x: string]: OpenAPIPathItemObject;
}

export interface OpenAPIInfoObject {
  title: string;
  version: string;
}

export interface OpenAPIObject {
  openapi: string;
  info: OpenAPIInfoObject;
  paths: OpenAPIPathsObject;
}

/**
 * The `data` of a response: the body of an `application/json` response, the
 * events of a `text/event-stream` response as they arrive, or the bytes of an
 * Arrow IPC stream. Without `Accept`, the client uses the JSON content when
 * present, then the event stream. With `Accept`, the client uses the matching
 * media type.
 */
type ExtractBodyForStatus<R, S extends keyof R, Accept> = R[S] extends { content?: infer C }
  ? [Accept] extends [never]
    ? C extends { 'application/json'?: infer M }
      ? BodyOfMediaType<'application/json', M>
      : C extends { 'text/event-stream'?: infer M }
        ? BodyOfMediaType<'text/event-stream', M>
        : undefined
    : Accept extends keyof C
      ? BodyOfMediaType<Accept, C[Accept]>
      : undefined
  : undefined;

/** The client's `data` for a response with media type `K` described by `M`. */
type BodyOfMediaType<K, M> = K extends OpenAPIContentTypeArrowStream
  ? ArrayBuffer
  : M extends { _T?: infer Body }
    ? K extends OpenAPIContentTypeEventStream
      ? AsyncIterable<Body>
      : Body
    : undefined;

type ResponseVariant<R, S extends keyof R, Accept> = {
  status: ToNumber<S>;
  data: ExtractBodyForStatus<R, S, Accept>;
};

type ResponsesOf<T> = T extends { responses?: infer R } ? NonNullable<R> : never;

type ResponsesByStatus<R extends object, Accept> = {
  [S in keyof R & (string | number)]: ResponseVariant<R, S, Accept>;
};

type IsSuccessStatus<S extends string | number> = `${S}` extends `2${string}` | `3${string}`
  ? true
  : false;

type SuccessResponsesByStatus<R extends object, Accept> = {
  [
    S in keyof R & (string | number) as IsSuccessStatus<S> extends true ? S : never
  ]: ResponseVariant<R, S, Accept>;
};

/**
 * Response union. By default, it includes only 2xx/3xx statuses because the
 * client throws on 4xx/5xx. `Accept` selects the response media type; `never`
 * uses the default media type.
 */
export type ClientResponseOf<T, ThrowHttpErrors extends boolean = true, Accept = never> =
  ResponsesOf<T> extends infer R
    ? R extends object
      ? ThrowHttpErrors extends true
        ? SuccessResponsesByStatus<R, Accept>[keyof SuccessResponsesByStatus<R, Accept>]
        : ResponsesByStatus<R, Accept>[keyof ResponsesByStatus<R, Accept>]
      : { status: number; data: unknown }
    : { status: number; data: unknown };

/** Infers the request body as a union of media-type types. Untyped media types contribute `unknown`. */
export type ExtractRequestBody<T> = T extends { requestBody?: infer RB }
  ? RB extends { content: infer C }
    ? { [TK in keyof C]: C[TK] extends { _T: infer Body } ? Body : unknown }[keyof C]
    : never
  : never;

export type ExtractParams<T> = T extends { _P?: infer P } ? P : never;

/** Builds request options from an operation's parameters and body. */
export type ClientRequestOptions<T> = (ExtractParams<T> extends never
  ? EmptyObject
  : ExtractParams<T>) &
  (ExtractRequestBody<T> extends never ? EmptyObject : { json: ExtractRequestBody<T> }) & {
    throwHttpErrors?: boolean;
    /** Request timeout in milliseconds; false leaves cancellation to the caller. */
    timeout?: number | false;
    /** Maximum transport retries. Use zero for mutations that must not be replayed. */
    retry?: number;
    /** Aborts the request when signalled. */
    signal?: AbortSignal;
    /** The media type to request with `Accept`, such as an Arrow IPC stream. */
    accept?: OpenAPIContentTypeArrowStream;
  };

/** Returns whether the operation requires parameters or a request body. */
export type HasRequiredOptions<T> =
  RequiredKeys<
    Omit<ClientRequestOptions<T>, 'throwHttpErrors' | 'signal' | 'timeout' | 'retry' | 'accept'>
  > extends never
    ? false
    : true;

type InferThrowHttpErrors<Opts> = Opts extends { throwHttpErrors: infer V extends boolean }
  ? V
  : true;

type InferAccept<Opts> = Opts extends { accept: infer A extends OpenAPIContentType } ? A : never;

export type OpenAPIHttpMethod =
  'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options' | 'trace';

/** Returns paths that define the requested HTTP method. */
export type PathsWithMethod<T extends OpenAPIObject, M extends OpenAPIHttpMethod> = {
  [P in keyof T['paths'] & string]: M extends keyof T['paths'][P] ? P : never;
}[keyof T['paths'] & string];

/** Returns the operation type for a path and method. */
export type OperationAt<
  T extends OpenAPIObject,
  P extends string,
  M extends OpenAPIHttpMethod,
> = P extends keyof T['paths'] ? (M extends keyof T['paths'][P] ? T['paths'][P][M] : never) : never;

/** Typed HTTP client derived from an OpenAPI specification. */
export type Client<T extends OpenAPIObject> = {
  get<
    P extends PathsWithMethod<T, 'get'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'get'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'get'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'get'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;

  post<
    P extends PathsWithMethod<T, 'post'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'post'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'post'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'post'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;

  put<
    P extends PathsWithMethod<T, 'put'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'put'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'put'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'put'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;

  patch<
    P extends PathsWithMethod<T, 'patch'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'patch'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'patch'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'patch'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;

  delete<
    P extends PathsWithMethod<T, 'delete'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'delete'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'delete'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'delete'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;

  head<
    P extends PathsWithMethod<T, 'head'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'head'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'head'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'head'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;

  options<
    P extends PathsWithMethod<T, 'options'>,
    Opts extends ClientRequestOptions<OperationAt<T, P, 'options'>>,
  >(
    path: P,
    ...args: HasRequiredOptions<OperationAt<T, P, 'options'>> extends true
      ? [options: Opts]
      : [options?: Opts]
  ): Promise<
    ClientResponseOf<OperationAt<T, P, 'options'>, InferThrowHttpErrors<Opts>, InferAccept<Opts>>
  >;
};
