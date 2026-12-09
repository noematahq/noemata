/**
 * A short, safe, human-readable description of an arbitrary cell value,
 * for error messages and diagnostics. Strings are returned verbatim
 * (truncated past 80 chars); objects/arrays render as their kind;
 * everything else stringifies.
 */
export function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  }
  if (value !== null && typeof value === 'object') {
    return Array.isArray(value) ? 'array' : (value.constructor?.name ?? 'object');
  }
  return String(value);
}
