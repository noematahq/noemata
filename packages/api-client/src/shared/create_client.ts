import type { KyInstance } from 'ky';
import type { Client, OpenAPIObject } from '@noemata/tinyschema/oats';
import { ResponseError } from '@noemata/tinyschema/oats';
import { readServerSentEvents } from './server_sent_events.ts';

interface RequestOptionsRuntime {
  path?: Record<string, string>;
  query?: Record<string, string>;
  json?: unknown;
  throwHttpErrors?: boolean;
  signal?: AbortSignal;
  timeout?: number | false;
  retry?: number;
  accept?: string;
}

/**
 * Interpolate path parameters into a URL template.
 * e.g., '/users/{id}' with { id: '123' } → '/users/123'
 */
function interpolatePath(template: string, params?: Record<string, string>): string {
  if (!params) return template;
  return template.replace(/\{([^}]+)\}/g, (_, key) => {
    const value = params[key];
    if (value === undefined) {
      throw new Error(`Missing path parameter: ${key}`);
    }
    return encodeURIComponent(value);
  });
}

/**
 * Create a request handler for a specific HTTP method.
 */
function createMethod(ky: KyInstance, method: string) {
  return async (
    path: string,
    options?: RequestOptionsRuntime,
  ): Promise<{ status: number; data: unknown }> => {
    const shouldThrow = options?.throwHttpErrors ?? true;
    const url = interpolatePath(path, options?.path);

    // ky sets the JSON content type when `json` is given. A request without a
    // body has no content type, because the server rejects a JSON content type
    // with an empty body.
    const kyOptions: Record<string, unknown> = {
      throwHttpErrors: false,
    };

    if (options?.query) {
      kyOptions.searchParams = options.query;
    }

    if (options?.json !== undefined) {
      kyOptions.json = options.json;
    }

    if (options?.signal) {
      kyOptions.signal = options.signal;
    }

    if (options?.timeout !== undefined) {
      kyOptions.timeout = options.timeout;
    }
    if (options?.retry !== undefined) {
      kyOptions.retry = options.retry;
    }
    if (options?.accept !== undefined) {
      kyOptions.headers = { accept: options.accept };
    }

    const response = await ky(url, {
      method,
      ...kyOptions,
    });

    const contentType = response.headers.get('content-type');
    const data = contentType?.includes('application/json')
      ? await response.json()
      : contentType?.includes('application/octet-stream') ||
          contentType?.includes('application/vnd.apache.arrow.stream')
        ? await response.arrayBuffer()
        : contentType?.includes('text/event-stream') && response.body !== null
          ? readServerSentEvents(response.body)
          : undefined;

    // The API answers a success with JSON, bytes, an Arrow stream, or an event stream, so any
    // other content type comes from something in between, such as a proxy's
    // HTML page. Its data would not match the operation's type.
    if (response.ok && contentType !== null && data === undefined) {
      throw new ResponseError(
        `${url} answered ${response.status} with ${contentType}, which is not a response of the API`,
        { code: 'unexpected_content_type', statusCode: response.status },
      );
    }

    if (shouldThrow && response.status >= 400) {
      const errorData = data as { message?: string; code?: string; details?: unknown } | undefined;
      throw new ResponseError(errorData?.message ?? response.statusText, {
        code: errorData?.code ?? 'unknown',
        statusCode: response.status,
        details: errorData?.details,
      });
    }

    return {
      status: response.status,
      data,
    };
  };
}

/** Create a typed client from a ky instance and OpenAPI spec. Request paths are relative to the page's origin. */
export function createClient<T extends OpenAPIObject>(ky: KyInstance): Client<T> {
  return {
    get: createMethod(ky, 'GET'),
    post: createMethod(ky, 'POST'),
    put: createMethod(ky, 'PUT'),
    patch: createMethod(ky, 'PATCH'),
    delete: createMethod(ky, 'DELETE'),
    head: createMethod(ky, 'HEAD'),
    options: createMethod(ky, 'OPTIONS'),
  } as unknown as Client<T>;
}
