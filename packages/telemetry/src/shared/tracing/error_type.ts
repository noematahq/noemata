/**
 * The `error.type` value for a failure: the error's class name, or the
 * thrown value's type when it is not an `Error`. Every instrument that
 * labels a failure uses this, so one failure has one name across spans and
 * the shared metrics.
 */
export function errorTypeOf(error: unknown): string {
  if (error instanceof Error) {
    return error.name && error.name !== 'Error' ? error.name : error.constructor.name;
  }
  return typeof error;
}
