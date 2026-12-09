import type { QueryFragment, QueryFragmentObject } from './query_fragment.ts';

/**
 * Normalize a string or QueryFragmentObject to a QueryFragmentObject.
 */
export function toFragmentObject<T extends QueryFragment>(
  value: T,
): Extract<T, QueryFragmentObject>;
export function toFragmentObject(value: QueryFragment): QueryFragmentObject {
  if (typeof value === 'string') {
    return { sql: value };
  }
  return value;
}
