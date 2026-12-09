type HTTPEffectErrorCode =
  | 'unavailable'
  | 'authentication'
  | 'request'
  | 'transport'
  | 'timeout'
  | 'response_size'
  | 'response_json'
  | 'status';

const messages: Record<HTTPEffectErrorCode, string> = {
  unavailable:
    'This host does not allow HTTP effects. Run the workflow on a host with an HTTP transport capability.',
  authentication:
    'Could not resolve the HTTP credential. Check the secret declaration and the host secret configuration.',
  request:
    'Invalid HTTP request. Use an HTTPS URL (or HTTP to localhost/loopback) without credentials or a fragment, string header values, and a body matching its declared format. GET and HEAD cannot have a body.',
  transport:
    'The HTTP request or response transfer failed. Check connectivity and the host destination policy.',
  timeout:
    'The HTTP request exceeded timeout_ms, including credential resolution and reading the response.',
  response_size: 'The HTTP response body or headers exceed the size limit.',
  response_json: 'The response Content-Type declares JSON, but the body is not valid JSON.',
  status:
    'The server returned a non-success status or a redirected response. Only direct 2xx responses are accepted.',
};

/** Sanitized HTTP failure; request URLs, bodies, and transport errors are never included. */
export class HTTPEffectError extends Error {
  readonly code: HTTPEffectErrorCode;
  readonly status: number | null;
  constructor(code: HTTPEffectErrorCode, status: number | null = null) {
    super(`@expr/http: ${messages[code]}${status === null ? '' : ` HTTP status: ${status}.`}`);
    this.name = 'HTTPEffectError';
    this.code = code;
    this.status = status;
  }
  static is(error: unknown): error is HTTPEffectError {
    return error instanceof HTTPEffectError;
  }
}
