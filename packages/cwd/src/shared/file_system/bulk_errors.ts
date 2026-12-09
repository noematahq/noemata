/**
 * Implements the `throwOnError: true` case of the `bulk` contract. One failed
 * operation is thrown as itself, and several are collected into a single
 * `AggregateError`. The `bulk` implementations share this function, so a
 * caller gets the same errors from every backend.
 */
export function throwBulkErrors(
  results: ReadonlyArray<{ error: Error } | { success: unknown }>,
): void {
  const errors = results
    .filter((result): result is { error: Error } => 'error' in result)
    .map((result) => result.error);
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} operations failed in bulk`);
  }
}
