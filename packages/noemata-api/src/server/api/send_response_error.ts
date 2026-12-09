import type { HttpErrorResponse } from '@noemata/specs/api/common/errors.ts';
import type { ResponseError } from '@noemata/tinyschema/oats';

type ErrorBody = HttpErrorResponse & { error: string; details?: unknown };

/**
 * The Fastify reply methods that `sendResponseError` calls, typed structurally so
 * that it accepts a reply of any route or server type.
 */
interface ErrorReply {
  status(statusCode: number): ErrorReply;
  type(contentType: string): ErrorReply;
  send(payload: ErrorBody): ErrorReply;
}

/** Sends `error` in the API error shape that every endpoint's error responses declare. */
export function sendResponseError(reply: ErrorReply, error: ResponseError): ErrorReply {
  return reply
    .status(error.statusCode)
    .type('application/json')
    .send({
      message: error.message,
      code: error.code,
      statusCode: error.statusCode,
      error: error.message,
      // `details` holds structured detail that the endpoint's error response
      // declares, such as the hashes behind a working-directory 409. It is left
      // out when the error has none, so those bodies keep the declared shape.
      ...(error.details === null ? {} : { details: error.details }),
    });
}
