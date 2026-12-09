import { scanPlaceholders } from '@noemata/clickhouse-sql/placeholders.ts';

/**
 * Returns parameter values in the form sent for `sql`. Float placeholders
 * preserve negative zero as `-0`; float arrays containing numbers, NULLs, or
 * nested arrays are serialized as ClickHouse array text. Other placeholder
 * types receive `0` for negative zero.
 */
export function clickhouseQueryParams(
  parameters: Record<string, unknown> | undefined,
  sql: string,
): Record<string, unknown> | undefined {
  if (parameters === undefined || !Object.values(parameters).some(holdsNegativeZero)) {
    return parameters;
  }
  const types = new Map(scanPlaceholders(sql).map(({ name, type }) => [name, type]));
  const sent: Record<string, unknown> = { ...parameters };
  for (const [name, value] of Object.entries(parameters)) {
    if (!holdsNegativeZero(value)) {
      continue;
    }
    sent[name] = /float/i.test(types.get(name) ?? '')
      ? signedZeroValue(value)
      : unsignedZero(value);
  }
  return sent;
}

/** Whether `value` is negative zero or contains one in a nested array. */
function holdsNegativeZero(value: unknown): boolean {
  return Array.isArray(value) ? value.some(holdsNegativeZero) : Object.is(value, -0);
}

/** Replaces negative zero with `0` in `value` and nested arrays. */
function unsignedZero(value: unknown): unknown {
  if (Object.is(value, -0)) {
    return 0;
  }
  return Array.isArray(value) ? value.map(unsignedZero) : value;
}

function signedZeroValue(value: unknown): unknown {
  if (Object.is(value, -0)) {
    return '-0';
  }
  return Array.isArray(value) ? (numberArrayText(value) ?? value) : value;
}

/**
 * Returns ClickHouse array text when `value` contains numbers, NULLs, or
 * nested arrays of those values. Returns `undefined` for other elements.
 */
function numberArrayText(value: readonly unknown[]): string | undefined {
  const elements: string[] = [];
  for (const element of value) {
    const text = Array.isArray(element) ? numberArrayText(element) : numberText(element);
    if (text === undefined) {
      return undefined;
    }
    elements.push(text);
  }
  return `[${elements.join(',')}]`;
}

/** Returns ClickHouse text for a number or NULL, or `undefined` for another value. */
function numberText(value: unknown): string | undefined {
  if (value === null) {
    return 'NULL';
  }
  if (typeof value !== 'number') {
    return undefined;
  }
  if (Number.isNaN(value)) {
    return 'nan';
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? 'inf' : '-inf';
  }
  return Object.is(value, -0) ? '-0' : String(value);
}
