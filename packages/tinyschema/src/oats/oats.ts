import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import type { Schema } from '../schema.ts';
import { ts } from '../tiny_schema.ts';
import type {
  FromParameterObjects,
  InferMediaType,
  OpenAPIInfoObject,
  OpenAPIMediaTypeInput,
  OpenAPIObject,
  OpenAPIOperationObject,
  OpenAPIParameterObject,
  OpenAPIPathItemObject,
  OpenAPIPathsObject,
  OpenAPIRequestBodyObject,
  OpenAPIResponseObject,
  OpenAPIResponsesObject,
  OpenAPIContentTypeEventStream,
  OpenAPIContentTypeJSON,
  OpenAPIContentTypeImage,
  OpenAPIContentTypeStream,
  OpenAPIContentTypeText,
  OpenAPIContentTypeMultipart,
  OpenAPIContentTypeAny,
  OpenAPIContentTypeProtobuf,
  OpenAPIContentTypeArrowStream,
} from './types.ts';

export type oats = {
  info(value: OpenAPIInfoObject): OpenAPIInfoObject;
  content<T extends OpenAPIMediaTypeInput>(media: T): InferMediaType<T>;
  json<T extends OpenAPIMediaTypeInput>(
    media: T,
  ): Record<OpenAPIContentTypeJSON, InferMediaType<T>>;
  text(): Record<OpenAPIContentTypeText, { _T?: string; schema?: Schema }>;
  multipart(): Record<OpenAPIContentTypeMultipart, { _T?: string; schema?: Schema }>;
  /** Matches any media type and reads the body as bytes. */
  any(): Record<OpenAPIContentTypeAny, { _T?: unknown; schema?: Schema }>;
  stream(): Record<OpenAPIContentTypeStream, { _T?: unknown; schema?: Schema }>;
  /** A server-sent event stream whose events are JSON values of `schema`, one per unnamed `data:` frame. */
  eventStream<T>(media: {
    schema: Schema<T>;
  }): Record<OpenAPIContentTypeEventStream, { _T?: T; schema: Schema<T> }>;
  protobuf(): Record<OpenAPIContentTypeProtobuf, { _T?: unknown; schema?: Schema }>;
  /** An Arrow IPC stream. The client reads the body as bytes. */
  arrow(): Record<OpenAPIContentTypeArrowStream, { _T?: unknown; schema?: Schema }>;
  /** A PNG, JPEG, GIF, or WebP image. */
  image(): Record<OpenAPIContentTypeImage, { _T?: unknown; schema?: Schema }>;
  object<T extends Omit<OpenAPIObject, 'openapi'>>(obj: T): T & { openapi: string };
  operation<const T extends OpenAPIOperationObject>(
    operation: T,
  ): T & {
    _P?: T extends { parameters: infer P extends OpenAPIParameterObject[] }
      ? FromParameterObjects<P>
      : EmptyObject;
  };
  parameter<const T extends OpenAPIParameterObject>(parameter: T): T;
  path<T extends OpenAPIPathItemObject>(path: T): T;
  paths<T extends OpenAPIPathsObject>(paths: T): T;
  requestBody<T extends OpenAPIRequestBodyObject>(requestBody: T): T;
  responses<T extends OpenAPIResponsesObject>(responses: T): T;
  response<T extends OpenAPIResponseObject>(response: T): T;
};

const identity = <T>(value: T) => value;

function resolveMediaType<T extends OpenAPIMediaTypeInput>(media: T): InferMediaType<T> {
  return media as unknown as InferMediaType<T>;
}

export const oats: oats = {
  info: identity,
  content: resolveMediaType,
  json: (media) => ({ 'application/json': resolveMediaType(media) }),
  text: () => ({
    'text/plain': {
      schema: ts.string(),
    },
  }),
  multipart: () => ({
    'multipart/form-data': {
      schema: ts.string(),
    },
  }),
  any: () => ({
    '*/*': {
      schema: ts.string({ format: 'binary' }),
    },
  }),
  stream: () => ({
    'application/octet-stream': {
      schema: ts.string({ format: 'binary' }),
    },
  }),
  eventStream: (media) => ({ 'text/event-stream': media }),
  arrow: () => ({
    'application/vnd.apache.arrow.stream': {
      schema: ts.string({ format: 'binary' }),
    },
  }),
  protobuf: () => ({
    'application/x-protobuf': {
      schema: ts.string({ format: 'binary' }),
    },
  }),
  image: () => {
    const media = { schema: ts.string({ format: 'binary' }) };
    return { 'image/png': media, 'image/jpeg': media, 'image/gif': media, 'image/webp': media };
  },
  object: (obj) => ({ ...obj, openapi: '3.1.0' }),
  operation(obj) {
    return obj as any;
  },
  parameter: identity,
  path: identity,
  paths: identity,
  requestBody: identity,
  responses: identity,
  response: identity,
};
