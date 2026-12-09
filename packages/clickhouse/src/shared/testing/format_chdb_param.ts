import { escapeStringLiteral } from '../db/format.ts';

/**
 * Serialize a JS value as a ClickHouse parameter string.
 *
 * chDB receives parameters via `SET param_<name> = '<value>'` and parses
 * the literal according to the type declared in the `{name:Type}`
 * placeholder. The string we produce here is therefore the *unquoted*
 * payload; {@link escapeStringLiteral} handles the surrounding single-quote
 * escaping.
 */
function formatChDBParam(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'boolean') {
    // Match the multipart HTTP path in execute_with_external_tables.ts,
    // which serializes booleans via `String(value)` to 'true'/'false'.
    // ClickHouse's Bool parameter parser accepts both forms, so the
    // server-side result is identical; keeping the two backends
    // byte-equivalent avoids latent divergence.
    return value ? 'true' : 'false';
  }
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (Array.isArray(value)) {
    return formatArrayLiteral(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

/**
 * Render a JS array as a ClickHouse array literal payload (e.g.
 * `['a','b']`, `[1,2,3]`, `[[1,2],[3]]`). Strings are single-quoted with
 * `'` doubled to match ClickHouse's parser; numbers/booleans are emitted
 * as-is. JSON.stringify would render strings with double quotes, which
 * the server rejects for `Array(String)` parameter values.
 */
function formatArrayLiteral(value: readonly unknown[]): string {
  return `[${value.map((item) => formatArrayElement(item)).join(',')}]`;
}

function formatArrayElement(value: unknown): string {
  if (typeof value === 'string') {
    return escapeStringLiteral(value);
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (Array.isArray(value)) {
    return formatArrayLiteral(value);
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * Build the multi-statement SQL prefix that sets every parameter for the
 * next query in a chDB session. Returns an empty string when no params
 * are present.
 */
export function buildParamSetPrefix(params?: Record<string, unknown>): string {
  if (!params) {
    return '';
  }
  const entries = Object.entries(params);
  if (entries.length === 0) {
    return '';
  }
  return entries
    .map(([name, value]) => `SET param_${name} = ${escapeStringLiteral(formatChDBParam(value))};\n`)
    .join('');
}
