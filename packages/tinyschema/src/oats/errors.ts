/** Error options, including the endpoint's structured `details` payload. */
interface ResponseErrorOptions extends ErrorOptions {
  details?: unknown;
}

type ErrorConstructorArgs = [] | [string] | [string, ResponseErrorOptions] | [ResponseErrorOptions];

function createErrorClass(defaults: {
  code: string;
  name: string;
  statusCode: number;
  message: string;
}) {
  return class ResponseErrorClass extends ResponseError {
    static readonly statusCode = defaults.statusCode;

    constructor(...args: ErrorConstructorArgs) {
      const message = typeof args[0] === 'string' ? args[0] : defaults.message;
      const errorOpts = typeof args[0] === 'string' ? args[1] : args[0];
      super(
        message,
        {
          code: defaults.code,
          statusCode: defaults.statusCode,
          details: errorOpts?.details,
        },
        errorOpts,
      );
      this.name = defaults.name;
    }
  };
}

export class ResponseError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  /** Structured payload from the response body, or `null` when none exists. */
  public readonly details: unknown;
  constructor(
    message: string,
    options: { code: string; statusCode: number; details?: unknown },
    errorOptions?: ErrorOptions,
  ) {
    super(message, errorOptions);
    this.name = 'ResponseError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details ?? null;
  }
}

export class BadRequestError extends createErrorClass({
  code: 'bad_request',
  name: 'BadRequestError',
  message: 'Bad request',
  statusCode: 400,
}) {}

export class UnauthorizedError extends createErrorClass({
  code: 'unauthorized',
  name: 'UnauthorizedError',
  message: 'Unauthorized',
  statusCode: 401,
}) {}

export class ForbiddenError extends createErrorClass({
  code: 'forbidden',
  name: 'ForbiddenError',
  message: 'Forbidden',
  statusCode: 403,
}) {}

export class NotFoundError extends createErrorClass({
  code: 'not_found',
  name: 'NotFoundError',
  message: 'Not found',
  statusCode: 404,
}) {}

export class InternalError extends createErrorClass({
  code: 'internal',
  name: 'InternalError',
  message: 'Internal error',
  statusCode: 500,
}) {}

export class ServiceUnavailableError extends createErrorClass({
  code: 'service_unavailable',
  name: 'ServiceUnavailableError',
  message: 'Service unavailable',
  statusCode: 503,
}) {}

export class NotImplementedError extends createErrorClass({
  code: 'not_implemented',
  name: 'NotImplementedError',
  message: 'Not implemented',
  statusCode: 501,
}) {}

export class ConflictError extends createErrorClass({
  code: 'conflict',
  name: 'ConflictError',
  message: 'Conflict',
  statusCode: 409,
}) {}

export class PayloadTooLargeError extends createErrorClass({
  code: 'payload_too_large',
  name: 'PayloadTooLargeError',
  message: 'Payload too large',
  statusCode: 413,
}) {}

export class UnsupportedMediaTypeError extends createErrorClass({
  code: 'unsupported_media_type',
  name: 'UnsupportedMediaTypeError',
  message: 'Unsupported media type',
  statusCode: 415,
}) {}
