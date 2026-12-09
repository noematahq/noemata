import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { HTTPRequest } from '@noemata/frames-schema/effects/http_schema.ts';
import { isLoopbackHost } from '@noemata/std/loopback_host.ts';
import type { EffectHTTPRequest } from './http_transport.ts';
import { HTTPRequestError } from './http_request_error.ts';
import { HTTPEffectError } from './http_errors.ts';
import { HTTP_BODY_LIMIT } from './http_limits.ts';

/** Validate evaluated request values without coercing objects or credential handles. */
export function prepareHTTPRequest(
  props: HTTPRequest,
  url: unknown,
  headerValues: readonly unknown[],
  bodyValue: unknown,
): EffectHTTPRequest {
  try {
    const parsed = requestURL(url);
    const headers = requestHeaders(props.headers, headerValues);
    const { body, contentType } = requestBody(props.body, bodyValue);
    const method = props.method ?? 'GET';
    if ((method === 'GET' || method === 'HEAD') && body !== null) {
      throw new HTTPRequestError('method_body');
    }
    if (contentType && !headers.has('content-type')) {
      headers.set('content-type', contentType);
    }
    checkRequestSize(parsed.href, headers, body);
    return { url: parsed.href, method, headers, body, redirect: 'error', credentials: 'omit' };
  } catch (error) {
    if (HTTPEffectError.is(error)) {
      throw error;
    }
    // Native URL/header/serialization errors can contain credentials or request content.
    throw new HTTPEffectError('request');
  }
}

function requestURL(value: unknown): URL {
  try {
    if (typeof value !== 'string') {
      throw new HTTPRequestError('url');
    }
    const url = new URL(value);
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new HTTPRequestError('url');
    }
    return url;
  } catch {
    throw new HTTPRequestError('url');
  }
}

function requestHeaders(definition: HTTPRequest['headers'], values: readonly unknown[]): Headers {
  const headers = new Headers();
  try {
    Object.keys(definition ?? {}).forEach((name, index) => {
      const value = values[index];
      if (typeof value !== 'string') {
        throw new HTTPRequestError('headers');
      }
      headers.set(name, value);
    });
  } catch {
    throw new HTTPRequestError('headers');
  }
  return headers;
}

function requestBody(
  definition: HTTPRequest['body'],
  value: unknown,
): {
  body: string | null;
  contentType: string | null;
} {
  if (!definition) {
    return { body: null, contentType: null };
  }
  if ('json' in definition) {
    let body: string | undefined;
    try {
      body = JSON.stringify(value);
    } catch {
      throw new HTTPRequestError('json');
    }
    if (body === undefined) {
      throw new HTTPRequestError('json');
    }
    return { body, contentType: 'application/json' };
  }
  if ('text' in definition) {
    if (typeof value !== 'string') {
      throw new HTTPRequestError('text');
    }
    return { body: value, contentType: 'text/plain; charset=utf-8' };
  }
  return { body: formBody(value), contentType: 'application/x-www-form-urlencoded' };
}

function formBody(value: unknown): string {
  if (!isPlainObject(value)) {
    throw new HTTPRequestError('form');
  }
  const form = new URLSearchParams();
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new HTTPRequestError('form');
    }
    form.append(key, entry);
  }
  return form.toString();
}

/** Enforce the total request limit, including any resolved authorization header. */
export function checkRequestSize(url: string, headers: Headers, body: string | null): void {
  const size = new TextEncoder().encode(
    url + JSON.stringify([...headers]) + (body ?? ''),
  ).byteLength;
  if (size > HTTP_BODY_LIMIT) {
    throw new HTTPRequestError('size');
  }
}
