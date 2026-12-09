/** Resolved request passed to a trusted host transport. */
export interface EffectHTTPRequest {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
  redirect: 'error';
  credentials: 'omit';
}

/** Hosts can preserve repeated raw headers; native Fetch responses also satisfy this shape. */
export interface EffectHTTPResponse {
  status: number;
  headers: Iterable<readonly [string, string]>;
  body: ReadableStream<Uint8Array> | null;
  redirected: boolean;
}

/**
 * The host must enforce destination/address policy at connection time and honor
 * cancellation, redirect refusal, and credential omission. Never grant raw fetch
 * to untrusted workflows. Production hosts require an explicit destination grant.
 */
export type HTTPTransport = (
  request: EffectHTTPRequest,
  signal: AbortSignal,
) => Promise<EffectHTTPResponse>;
