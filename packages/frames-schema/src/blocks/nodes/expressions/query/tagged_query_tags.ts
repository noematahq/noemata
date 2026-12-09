/** The bare tag names a tagged query level may use, in canonical order. */
export const TAGGED_QUERY_TAGS = [
  'query',
  'unbound_query',
  'range_query',
  'timeseries_query',
] as const;

export type TaggedQueryTag = (typeof TAGGED_QUERY_TAGS)[number];

/** Whether `value` is a single-key object whose key is one of `tags`. */
export function isTaggedWith(value: unknown, tags: readonly string[]): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && tags.includes(keys[0]!);
}
