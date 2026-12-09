import type { Table } from '@noemata/table/table.ts';
import type { SecretResolver } from '@noemata/secrets/shared/secret_resolver.ts';
import { SecretHandle } from '@noemata/secrets/shared/secret_handle.ts';
import type { TriggerContextValue } from './trigger_context.ts';
import { authenticateHTTPRequest, type HTTPAuthentication } from './http_authentication.ts';
import { HTTPAuthenticationError } from './http_authentication_error.ts';
import { HTTPEffectError } from './http_errors.ts';
import { HTTPRequestError } from './http_request_error.ts';
import { executeHTTPRequest } from './execute_http_request.ts';
import type { EffectHTTPRequest, HTTPTransport } from './http_transport.ts';
import { PreviewStop } from './preview_stop.ts';

/** Prepared inputs; authentication remains an opaque reference until execution. */
export interface HTTPOperation {
  request: EffectHTTPRequest;
  authentication: HTTPAuthentication | null;
  timeoutMs: number;
}

/** Host service for one HTTP effect, including credential resolution and response conversion. */
export type HTTPService = (
  operation: HTTPOperation,
  context: TriggerContextValue,
  signal: AbortSignal,
) => Promise<Table>;

/** Denies network effects on hosts without an HTTP grant. */
export const unavailableHTTPService: HTTPService = async () => {
  throw new HTTPEffectError('unavailable');
};

/** Build the executing service from host-owned network and credential grants. */
export function createHTTPService(
  transport: HTTPTransport | null,
  secrets: SecretResolver | null,
): HTTPService {
  if (transport === null) {
    return unavailableHTTPService;
  }
  return async ({ request, authentication, timeoutMs }, context, signal) => {
    if (authentication !== null && secrets === null) {
      throw new HTTPAuthenticationError('unavailable');
    }
    return executeHTTPRequest(
      authentication === null || secrets === null
        ? transport
        : async (request, signal) =>
            transport(
              await authenticateHTTPRequest(
                request,
                authentication,
                context.secretDefinitions,
                secrets,
                signal,
              ),
              signal,
            ),
      request,
      timeoutMs,
      signal,
    );
  };
}

/** Safe report metadata; URL paths, query strings, header values and bodies may contain secrets. */
export interface HTTPPreview {
  method: string;
  origin: string;
  headerNames: string[];
  bodyBytes: number;
  authentication: { scheme: 'bearer' | 'basic'; secret: string } | null;
  runId: string;
  stepIndex: number;
}

/** Capture a redacted request without resolving credentials or inventing a response. */
export function createPreviewHTTPService(report: (request: HTTPPreview) => void): HTTPService {
  return async ({ request, authentication, timeoutMs }, context, signal) => {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new HTTPRequestError('timeout');
    }
    let credential: HTTPPreview['authentication'] = null;
    if (authentication !== null) {
      if (request.headers.has('authorization')) {
        throw new HTTPAuthenticationError('header_conflict');
      }
      const handle =
        'bearer' in authentication ? authentication.bearer : authentication.basic.password;
      if (!SecretHandle.is(handle)) {
        throw new HTTPAuthenticationError('secret_handle');
      }
      credential = { scheme: 'bearer' in authentication ? 'bearer' : 'basic', secret: handle.path };
    }
    report({
      method: request.method,
      origin: new URL(request.url).origin,
      headerNames: [...request.headers.keys()],
      bodyBytes: new TextEncoder().encode(request.body ?? '').byteLength,
      authentication: credential,
      runId: context.runId,
      stepIndex: context.stepIndex,
    });
    throw new PreviewStop();
  };
}
