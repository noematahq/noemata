/**
 * The message of the last error in `error`'s chain of `cause` errors. A chain
 * that loops ends at the last error before the first repeat.
 */
export function innermostErrorMessage(error: unknown): string {
  const visited = new Set<Error>();
  let cursor = error;
  while (cursor instanceof Error && cursor.cause instanceof Error && !visited.has(cursor.cause)) {
    visited.add(cursor);
    cursor = cursor.cause;
  }
  return (cursor as Error).message;
}
