import Stream from 'node:stream';
import type { FastifyReply } from 'fastify';
import type { Required, UnionToIntersection, ValuesType } from 'utility-types';
import type { ToNumber } from '@noemata/std-types/casts.ts';
import type {
  OpenAPIResponsesObject,
  OpenAPIResponseObject,
  OpenAPIContentTypeJSON,
  OpenAPIMediaTypeObject,
  OpenAPIContentType,
  OpenAPIContentTypeEventStream,
  OpenAPIContentTypeImage,
  OpenAPIContentTypeStream,
  OpenAPIContentTypeArrowStream,
} from '@noemata/tinyschema/oats';

/**
 * Upstream response headers that must not be forwarded when proxying:
 *
 * - `content-encoding`/`content-length`: `fetch` transparently decodes the
 *   body, so the original encoding/length would make the client decode
 *   already-decoded bytes (or truncate to the compressed length).
 * - the connection-specific (hop-by-hop) headers: illegal on an HTTP/2 reply
 *   (Node rejects them → the client sees `ERR_HTTP2_PROTOCOL_ERROR`), and
 *   meaningless to forward over any connection. ClickHouse, for one, returns
 *   `Connection: Keep-Alive`.
 */
const FORWARD_SKIP_HEADERS = new Set([
  'content-encoding',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
]);

type StatusCodeOf<TOpenAPIResponsesObject extends OpenAPIResponsesObject | undefined> =
  TOpenAPIResponsesObject extends OpenAPIResponsesObject
    ? keyof TOpenAPIResponsesObject & string
    : never;

type StatusKeyOf<
  TOpenAPIResponsesObject extends OpenAPIResponsesObject | undefined,
  TStatusCode extends number,
> = TOpenAPIResponsesObject extends OpenAPIResponsesObject
  ? Extract<keyof TOpenAPIResponsesObject, `${TStatusCode}`>
  : never;

interface JSONResponse<
  TStatusCode extends number,
  TContentType extends OpenAPIContentTypeJSON,
  TMediaObject extends OpenAPIMediaTypeObject | undefined,
> {
  json: (
    ...data: TMediaObject extends OpenAPIMediaTypeObject ? [TMediaObject['_T']] : []
  ) => Response<
    TStatusCode,
    TContentType,
    TMediaObject extends OpenAPIMediaTypeObject ? TMediaObject['_T'] : undefined
  >;
}

interface StreamResponse<
  TStatusCode extends number,
  TContentType extends OpenAPIContentTypeStream,
> {
  stream: (stream: Stream.Readable) => Response<TStatusCode, TContentType, unknown>;
}

interface EventStreamResponse<
  TStatusCode extends number,
  TContentType extends OpenAPIContentTypeEventStream,
> {
  /**
   * Streams a server-sent event body, whose frames `stream` yields, with
   * `Content-Type: text/event-stream` and headers that turn off proxy
   * buffering. The response stays open until the stream ends or the client
   * disconnects.
   */
  eventStream: (stream: Stream.Readable) => Response<TStatusCode, TContentType, unknown>;
}

interface ArrowResponse<TStatusCode extends number> {
  /** Sends Arrow IPC stream bytes with `Content-Type: application/vnd.apache.arrow.stream`. */
  arrow: (bytes: Uint8Array) => Response<TStatusCode, OpenAPIContentTypeArrowStream, Uint8Array>;
}

interface ImageResponse<TStatusCode extends number> {
  /**
   * Streams an image with an ETag and `Cache-Control: private, no-cache` so
   * browsers can revalidate cached images before use.
   */
  image: (
    stream: Stream.Readable,
    options: { contentType: OpenAPIContentTypeImage; etag: string },
  ) => Response<TStatusCode, OpenAPIContentTypeImage, unknown>;
}

export type Send<
  TStatusCode extends number,
  TOpenAPIResponseObject extends OpenAPIResponseObject | undefined,
> =
  TOpenAPIResponseObject extends Required<OpenAPIResponseObject, 'content'>
    ? UnionToIntersection<
        ValuesType<{
          [TKey in keyof TOpenAPIResponseObject['content']]: TKey extends OpenAPIContentTypeJSON
            ? JSONResponse<
                TStatusCode,
                OpenAPIContentTypeJSON,
                TOpenAPIResponseObject['content'][TKey]
              >
            : TKey extends OpenAPIContentTypeStream
              ? StreamResponse<TStatusCode, OpenAPIContentTypeStream>
              : TKey extends OpenAPIContentTypeEventStream
                ? EventStreamResponse<TStatusCode, OpenAPIContentTypeEventStream>
                : TKey extends OpenAPIContentTypeArrowStream
                  ? ArrowResponse<TStatusCode>
                  : TKey extends OpenAPIContentTypeImage
                    ? ImageResponse<TStatusCode>
                    : never;
        }>
      >
    : {
        /** Sends a response without a body. `headers` are added to the response. */
        send(
          headers?: Readonly<Record<string, string>>,
        ): Response<TStatusCode, OpenAPIContentType, unknown>;
        _T?: TOpenAPIResponseObject;
      };

/**
 * Returns headers that allow browsers to store a response and revalidate it
 * with `etag` before reuse. A 304 response repeats these headers.
 */
export function revalidationHeaders(etag: string): Record<string, string> {
  return { etag, 'cache-control': 'private, no-cache' };
}

export class Response<TStatusCode extends number, TContentType extends OpenAPIContentType, TData> {
  private readonly fastifyReply: FastifyReply;
  private readonly statusCode: TStatusCode;
  private readonly contentType: TContentType;
  private readonly data?: TData;
  private readonly customUnwrap?: (reply: FastifyReply) => Promise<void>;

  constructor(
    fastifyReply: FastifyReply,
    statusCode: TStatusCode,
    contentType: TContentType,
    data?: TData,
    customUnwrap?: (reply: FastifyReply) => Promise<void>,
  ) {
    this.fastifyReply = fastifyReply;
    this.statusCode = statusCode;
    this.contentType = contentType;
    this.data = data;
    this.customUnwrap = customUnwrap;
  }

  async unwrap() {
    if (this.customUnwrap) {
      await this.customUnwrap(this.fastifyReply);
      return;
    }
    await this.fastifyReply
      .status(Number(this.statusCode))
      .type(this.contentType)
      .send(...(this.data === undefined ? [] : [this.data]));
  }
}

export class ResponseFactory<TOpenAPIResponsesObject extends OpenAPIResponsesObject | undefined> {
  private readonly fastifyReply;
  constructor(fastifyReply: FastifyReply) {
    this.fastifyReply = fastifyReply;
  }

  /**
   * Forward an upstream `fetch` Response (status, headers, body) directly to the
   * client. Used for opaque proxy routes where the response shape is dictated by
   * the upstream service rather than the API contract.
   */
  /**
   * Relay `upstream` as it arrived: its status, its forwardable headers and its
   * body. `headers` adds the relaying hop's own headers on top, overwriting an
   * upstream header of the same name. The ClickHouse proxy reports what the hop
   * itself spent through it.
   */
  passthrough(
    upstream: globalThis.Response,
    headers?: Readonly<Record<string, string>>,
  ): Response<number, OpenAPIContentType, unknown> {
    return new Response(
      this.fastifyReply,
      upstream.status,
      'application/octet-stream',
      undefined,
      async (reply) => {
        reply.status(upstream.status);
        upstream.headers.forEach((value, key) => {
          if (FORWARD_SKIP_HEADERS.has(key.toLowerCase())) {
            return;
          }
          reply.header(key, value);
        });
        for (const [key, value] of Object.entries(headers ?? {})) {
          reply.header(key, value);
        }
        if (upstream.body) {
          await reply.send(Stream.Readable.fromWeb(upstream.body as never));
        } else {
          await reply.send();
        }
      },
    );
  }

  reply<TStatusCode extends ToNumber<StatusCodeOf<TOpenAPIResponsesObject>>>(
    status: TStatusCode,
  ): Send<
    TStatusCode,
    TOpenAPIResponsesObject extends OpenAPIResponsesObject
      ? TOpenAPIResponsesObject[StatusKeyOf<TOpenAPIResponsesObject, TStatusCode>]
      : never
  > {
    return {
      json: (...data: any[]) => {
        return new Response(this.fastifyReply, status, 'application/json', ...data);
      },
      stream: (stream: Stream.Readable) => {
        return new Response(this.fastifyReply, status, 'application/octet-stream', stream);
      },
      arrow: (bytes: Uint8Array) => {
        return new Response(
          this.fastifyReply,
          status,
          'application/vnd.apache.arrow.stream',
          bytes,
        );
      },
      send: (headers: Readonly<Record<string, string>> = {}) => {
        return new Response(
          this.fastifyReply,
          status,
          'application/octet-stream',
          undefined,
          async (reply) => {
            await reply.status(Number(status)).headers(headers).send();
          },
        );
      },
      image: (
        stream: Stream.Readable,
        { contentType, etag }: { contentType: OpenAPIContentTypeImage; etag: string },
      ) => {
        return new Response(this.fastifyReply, status, contentType, stream, async (reply) => {
          await reply
            .status(Number(status))
            .type(contentType)
            .headers(revalidationHeaders(etag))
            .send(stream);
        });
      },
      eventStream: (stream: Stream.Readable) => {
        // `customUnwrap` adds the SSE no-buffering headers on top of the
        // content type the default unwrap would set.
        return new Response(
          this.fastifyReply,
          status,
          'text/event-stream',
          stream,
          async (reply) => {
            await reply
              .status(Number(status))
              .type('text/event-stream')
              .header('cache-control', 'no-cache, no-transform')
              .header('x-accel-buffering', 'no')
              .send(stream);
          },
        );
      },
    } as unknown as Send<
      TStatusCode,
      TOpenAPIResponsesObject extends OpenAPIResponsesObject
        ? TOpenAPIResponsesObject[StatusKeyOf<TOpenAPIResponsesObject, TStatusCode>]
        : never
    >;
  }
}
