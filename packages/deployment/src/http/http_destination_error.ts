import { HTTPEffectError } from '@noemata/frames/shared/effects/http_errors.ts';

const messages = {
  host: 'Use an HTTPS URL on port 443 whose hostname appears in workflows.http.allowed_hosts. Local HTTP/HTTPS on any port requires workflows.http.allow_localhost. Credentials and fragments are not allowed.',
  address:
    'The destination resolved outside the permitted address range. Public hosts require public unicast addresses; localhost requests require loopback addresses.',
  headers:
    'Remove routing and framing headers (Host, Connection, Content-Length, Transfer-Encoding, Upgrade, Trailer, TE, Expect, or proxy headers). The transport supplies them.',
  encoding:
    'The server returned a compressed response despite Accept-Encoding: identity. Use an endpoint that supports uncompressed responses.',
} as const;

/** Destination failures omit URLs, DNS answers, headers, and credentials. */
export class HTTPDestinationError extends HTTPEffectError {
  readonly reason: keyof typeof messages;
  constructor(reason: keyof typeof messages) {
    super('transport');
    this.reason = reason;
    this.name = 'HTTPDestinationError';
    this.message = `@expr/http: ${messages[reason]}`;
  }
  static override is(error: unknown): error is HTTPDestinationError {
    return error instanceof HTTPDestinationError;
  }
}
