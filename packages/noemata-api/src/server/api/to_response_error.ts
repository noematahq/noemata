import {
  isAccessDeniedError,
  isAuthenticationFailedError,
} from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import { describeError, someError } from '@noemata/std/error.ts';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  NotImplementedError,
  PayloadTooLargeError,
  ResponseError,
  ServiceUnavailableError,
  UnauthorizedError,
  UnsupportedMediaTypeError,
} from '@noemata/tinyschema/oats';

interface ResponseErrorClass {
  readonly statusCode: number;
  new (message: string, options: ErrorOptions): ResponseError;
}

const RESPONSE_ERROR_BY_STATUS = new Map<number, ResponseErrorClass>(
  [
    BadRequestError,
    UnauthorizedError,
    ForbiddenError,
    NotFoundError,
    ConflictError,
    PayloadTooLargeError,
    UnsupportedMediaTypeError,
    InternalError,
    NotImplementedError,
    ServiceUnavailableError,
  ].map((ErrorClass) => [ErrorClass.statusCode, ErrorClass]),
);

/**
 * Returns the API error that the server sends for `error`. A `ResponseError` is
 * returned unchanged. A missing ClickHouse grant anywhere in the error tree,
 * for example inside a bulk operation's `AggregateError`, becomes a
 * `ForbiddenError` with ClickHouse's message, which contains the grant and its
 * table. The authenticated routes turn rejected ClickHouse credentials into a
 * `ResponseError` before this function sees them (see
 * `attributeCredentialRejection`). Fastify and its plugins set a numeric `statusCode` on
 * their errors (`FST_ERR_VALIDATION`, `FST_ERR_CTP_BODY_TOO_LARGE`, …), and
 * such an error becomes the API error for that status with the same message. A
 * client error status that has no API error, such as the 416 that
 * `@fastify/static` sends for an unsatisfiable range, becomes a
 * `BadRequestError`. Any other error becomes an `InternalError`.
 */
export function toResponseError(error: unknown): ResponseError {
  if (error instanceof ResponseError) {
    return error;
  }
  if (someError(error, isAccessDeniedError)) {
    return new ForbiddenError(describeError(error), { cause: error });
  }
  const statusCode =
    error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode
      : 500;
  const ErrorClass =
    RESPONSE_ERROR_BY_STATUS.get(statusCode) ??
    (statusCode >= 400 && statusCode < 500 ? BadRequestError : InternalError);
  return new ErrorClass(describeError(error), { cause: error });
}

/**
 * Whether ClickHouse refused the request because it rejected the credentials
 * or a grant is missing, anywhere in the error tree of `error`. A route answers
 * such an error with 401 or 403.
 */
export function refusesRequest(error: unknown): boolean {
  return someError(error, (node) => isAuthenticationFailedError(node) || isAccessDeniedError(node));
}
