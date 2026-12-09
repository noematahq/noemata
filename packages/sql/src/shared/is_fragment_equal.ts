import type { QueryFragment, QueryValueExpression } from './query_fragment.ts';
import { isQueryIdentifierObject } from './query_fragment.ts';
import { toFragmentObject } from './to_fragment_object.ts';

/**
 * Compares two QueryFragments for semantic equality, normalizing parameter
 * names. Two fragments are equal if their SQL structure is the same and
 * corresponding parameters have the same value, regardless of parameter
 * naming.
 *
 * For example, `{p0:String}` with `p0='foo'` is equal to `{p1:String}`
 * with `p1='foo'` as long as they appear in the same position.
 */
export function isFragmentEqual(a: QueryFragment, b: QueryFragment): boolean {
  const fragA = toFragmentObject(a);
  const fragB = toFragmentObject(b);

  const paramsA = fragA.parameters ?? {};
  const paramsB = fragB.parameters ?? {};

  // Extract parameter references from SQL: {name:Type} patterns
  const paramRefPattern = /\{(\w+):(\w+)\}/g;

  const refsA = [...fragA.sql.matchAll(paramRefPattern)];
  const refsB = [...fragB.sql.matchAll(paramRefPattern)];

  // Build positional value lists
  const valuesA = refsA.map((ref) => paramsA[ref[1]]);
  const valuesB = refsB.map((ref) => paramsB[ref[1]]);

  // Replace parameter names with canonical '$' but keep the type
  const normalizedSqlA = fragA.sql.replace(paramRefPattern, '{$$:$2}');
  const normalizedSqlB = fragB.sql.replace(paramRefPattern, '{$$:$2}');

  // Compare normalized SQL
  if (normalizedSqlA !== normalizedSqlB) {
    return false;
  }

  // Compare parameter values positionally
  if (valuesA.length !== valuesB.length) {
    return false;
  }

  for (let i = 0; i < valuesA.length; i++) {
    if (valuesA[i] !== valuesB[i]) {
      return false;
    }
  }

  return true;
}

/** Whether two value expressions have the same structure and bound values. */
export function isValueExpressionEqual(a: QueryValueExpression, b: QueryValueExpression): boolean {
  if (isQueryIdentifierObject(a) || isQueryIdentifierObject(b)) {
    return (
      isQueryIdentifierObject(a) && isQueryIdentifierObject(b) && a.identifier === b.identifier
    );
  }
  return isFragmentEqual(a, b);
}
