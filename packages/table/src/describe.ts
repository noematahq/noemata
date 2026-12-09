/**
 * Best-effort short label for an unknown value, suitable for error
 * messages. Returns one of:
 *
 * - `'null'` / `'undefined'`
 * - `'array'` for any array
 * - the constructor name for objects (`'Date'`, `'Map'`, …)
 * - the `typeof` for primitives (`'number'`, `'string'`, `'boolean'`,
 *   `'bigint'`, `'function'`, `'symbol'`)
 */
export function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') {
    return (value as object).constructor?.name ?? 'object';
  }
  return typeof value;
}
