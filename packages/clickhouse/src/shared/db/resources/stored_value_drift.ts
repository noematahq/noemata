import { nondeterministicCall } from '../rollup/nondeterministic_functions.ts';
import { sessionDependence } from '../rollup/session_dependence.ts';

/**
 * Returns why a stored column for `sql` may differ from the value a query
 * computes for the same row. Returns `undefined` when no such difference is
 * detected. The checks reject dependence on the inserting session's time zone
 * and calls to functions that can return different values for the same row.
 * Rollup parts use the same checks. `sql` must use physical columns.
 */
export function storedValueDrift(sql: string): string | undefined {
  const dependence = sessionDependence(sql, 'a stored column');
  if (dependence !== undefined) {
    return dependence;
  }
  const call = nondeterministicCall(sql);
  return call === undefined
    ? undefined
    : `calls ${call}, which can return a different value for the same row`;
}
