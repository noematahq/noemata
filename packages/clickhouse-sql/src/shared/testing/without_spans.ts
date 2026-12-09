/**
 * A deep copy of a tree with every `span` removed, so a test compares the
 * shape it cares about against a literal that does not spell offsets.
 */
export function withoutSpans<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => withoutSpans(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key !== 'span') {
        out[key] = withoutSpans(item);
      }
    }
    return out as T;
  }
  return value;
}
