function serialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(serialize).join(',')}]`;
  }
  const escaped = String(value)
    .replace(/[\\']/g, '\\$&')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return `'${escaped}'`;
}

/**
 * Returns the URL-encoded size of the largest array parameter after
 * `@clickhouse/client` serializes and encodes `parameters`. ClickHouse applies
 * `http_max_field_value_size` to this size.
 */
export function largestArrayParameterBytes(
  parameters: Record<string, unknown> | undefined,
): number {
  return Math.max(
    0,
    ...Object.values(parameters ?? {})
      .filter(Array.isArray)
      .map((value) => new URLSearchParams({ '': serialize(value) }).toString().length - 1),
  );
}

/** The default `http_max_field_value_size` of a ClickHouse server. */
export const HTTP_MAX_FIELD_VALUE_SIZE = 131072;
