import type { FastifyReply, FastifyRequest } from 'fastify';
import { ensureError } from '@noemata/std/error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { sendResponseError } from './send_response_error.ts';
import { toResponseError } from './to_response_error.ts';

/** The status for a request whose client disconnected before the response ended. */
const CLIENT_CLOSED_REQUEST = 499;

/**
 * Returns the server's error handler. It logs each error and answers it in the
 * API error shape. An error of a request whose client has disconnected is
 * logged at `debug` and answered with an empty 499: the client receives
 * nothing, and the error is usually the abort of the request's own work.
 */
export function createAPIErrorHandler(
  logger: Logger,
): (error: unknown, request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | void> {
  return async (error, request, reply) => {
    if (reply.sent) {
      return;
    }
    if (clientDisconnected(request.context)) {
      logger.debug(ensureError(error), 'The client disconnected before the response');
      return reply.status(CLIENT_CLOSED_REQUEST).send();
    }
    logger.error(ensureError(error));
    sendResponseError(reply, toResponseError(error));
    return reply;
  };
}

/**
 * Whether the request's disconnect signal has aborted. Only the API routes set
 * `signal` (see `createAPIContextPlugin`), and `context` is unset for an error
 * raised before the request-context hook runs.
 */
function clientDisconnected(context: unknown): boolean {
  return (
    typeof context === 'object' &&
    context !== null &&
    'signal' in context &&
    context.signal instanceof AbortSignal &&
    context.signal.aborted
  );
}
