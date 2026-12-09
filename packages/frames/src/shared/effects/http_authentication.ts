import { uint8ArrayToBase64 } from '@noemata/std/base64.ts';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { SecretHandle } from '@noemata/secrets/shared/secret_handle.ts';
import { SecretResolutionError } from '@noemata/secrets/shared/secret_resolution_error.ts';
import type { SecretResolver } from '@noemata/secrets/shared/secret_resolver.ts';
import type { EffectHTTPRequest } from './http_transport.ts';
import { HTTPAuthenticationError } from './http_authentication_error.ts';
import { HTTP_BODY_LIMIT } from './http_limits.ts';
import { checkRequestSize } from './http_request.ts';

/** Evaluated authentication inputs; credentials must remain opaque secret handles. */
export type HTTPAuthentication =
  { bearer: unknown } | { basic: { username: unknown; password: unknown } };

/** Resolve only pinned declarations and add authorization inside the request's lifetime. */
export async function authenticateHTTPRequest(
  request: EffectHTTPRequest,
  authentication: HTTPAuthentication,
  definitions: ReadonlyMap<string, SecretDefinition>,
  secrets: SecretResolver,
  signal: AbortSignal,
): Promise<EffectHTTPRequest> {
  signal.throwIfAborted();
  if (request.headers.has('authorization')) {
    throw new HTTPAuthenticationError('header_conflict');
  }
  const handle = 'bearer' in authentication ? authentication.bearer : authentication.basic.password;
  if (!SecretHandle.is(handle)) {
    throw new HTTPAuthenticationError('secret_handle');
  }
  const definition = definitions.get(handle.path);
  if (!definition) {
    throw new HTTPAuthenticationError('missing_declaration');
  }
  let value: string;
  try {
    value = await secrets.resolve(handle.path, definition, signal);
  } catch (error) {
    signal.throwIfAborted();
    // Reconstruct known failures; provider messages and causes may contain credentials.
    throw new HTTPAuthenticationError(
      SecretResolutionError.is(error) ? error.reason : 'resolution',
    );
  }
  signal.throwIfAborted();
  if (new TextEncoder().encode(value).byteLength > HTTP_BODY_LIMIT) {
    throw new HTTPAuthenticationError('credential_size');
  }
  let authorization: string;
  if ('bearer' in authentication) {
    if (!/^[A-Za-z0-9\-._~+/]+=*(?![\s\S])/.test(value)) {
      throw new HTTPAuthenticationError('bearer_format');
    }
    authorization = `Bearer ${value}`;
  } else {
    const { username } = authentication.basic;
    if (typeof username !== 'string' || username.includes(':') || hasControlCharacters(username)) {
      throw new HTTPAuthenticationError('basic_username');
    }
    if (hasControlCharacters(value)) {
      throw new HTTPAuthenticationError('basic_password');
    }
    const bytes = new TextEncoder().encode(`${username}:${value}`);
    if (bytes.length > HTTP_BODY_LIMIT) {
      throw new HTTPAuthenticationError('credential_size');
    }
    authorization = `Basic ${uint8ArrayToBase64(bytes)}`;
  }
  const headers = new Headers(request.headers);
  headers.set('authorization', authorization);
  checkRequestSize(request.url, headers, request.body);
  return { ...request, headers };
}

function hasControlCharacters(value: string): boolean {
  return [...value].some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
}
