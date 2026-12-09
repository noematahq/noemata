import { HTTPEffectError } from './http_errors.ts';
import { HTTP_BODY_LIMIT } from './http_limits.ts';

const messages = {
  url: 'url must be an absolute HTTPS URL, or HTTP to localhost/loopback, without credentials or a fragment.',
  headers: 'headers must have valid HTTP header names and string values without line breaks.',
  method_body: 'GET and HEAD requests cannot have a body. Remove body or change method.',
  json: 'body.json must evaluate to a JSON-serializable value.',
  text: 'body.text must evaluate to a string.',
  form: 'body.form must evaluate to an object with string values.',
  size: `The URL, headers, and body together exceed the ${HTTP_BODY_LIMIT}-byte request limit.`,
  timeout: 'timeout_ms must be an integer between 1 and 2147483647.',
};

/** Request validation failure that omits evaluated input values. */
export class HTTPRequestError extends HTTPEffectError {
  readonly reason: keyof typeof messages;

  constructor(reason: keyof typeof messages) {
    super('request');
    this.name = 'HTTPRequestError';
    this.reason = reason;
    this.message = `@expr/http: ${messages[reason]}`;
  }

  static override is(value: unknown): value is HTTPRequestError {
    return value instanceof HTTPRequestError;
  }
}
