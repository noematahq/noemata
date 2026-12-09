/**
 * Force a value into its JSON-representable form via a stringify round-trip:
 * `Date` becomes its ISO string (via `toJSON`), `bigint` a number (lossy above
 * 2^53 — the values crossing this boundary are observability readings, not
 * identifiers), a typed array (a list cell read off an Arrow column) a plain
 * array, `undefined` becomes `null`. The single serializer for engine values
 * leaving as plain data: workflow step checkpoints and effect log records.
 */
export function toJSONSafe(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }
  return JSON.parse(
    JSON.stringify(value, (key, entry: unknown) => {
      if (typeof entry === 'bigint') {
        return Number(entry);
      }
      if (isTypedArray(entry)) {
        return Array.from(entry);
      }
      return entry;
    }),
  );
}

/** A typed array (a list cell read off an Arrow column), which JSON would otherwise write as an object. */
function isTypedArray(value: unknown): value is ArrayLike<unknown> {
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}
