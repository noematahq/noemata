import { CommandRunnerUnavailableError } from '../blocks/nodes/expressions/command/command_errors.ts';

/**
 * Whether `error` reports only that the host runs no commands. A test render
 * runs none, so an `@expr/command` the page evaluates while loading fails with
 * this error on every page that has one.
 */
export function isCommandSkipped(error: unknown): boolean {
  if (CommandRunnerUnavailableError.is(error)) {
    return true;
  }
  if (error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every(isCommandSkipped);
  }
  return error instanceof Error && error.cause !== undefined && isCommandSkipped(error.cause);
}
