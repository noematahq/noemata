import type { QueryValueExpression } from './query_fragment.ts';
import { isQueryFragmentObject, isQueryValueExpression } from './query_fragment.ts';
import { isQueryAliasMap } from './structured_query.ts';

/** Whether a select item is the `*` projection, which covers every dimension. */
function isStar(expression: QueryValueExpression): boolean {
  if (typeof expression === 'string') {
    return expression.trim() === '*';
  }
  return isQueryFragmentObject(expression) && expression.sql.trim() === '*';
}

/** Returns the SELECT expressions covered by its items and whether it contains `*`. */
export function selectCoverage(items: readonly unknown[]): {
  covered: QueryValueExpression[];
  hasStar: boolean;
} {
  const covered: QueryValueExpression[] = [];
  let hasStar = false;

  for (const item of items) {
    if (isQueryValueExpression(item)) {
      if (isStar(item)) {
        hasStar = true;
      } else {
        covered.push(item);
      }
      continue;
    }
    if (!isQueryAliasMap(item)) {
      continue;
    }
    for (const [alias, value] of Object.entries(item.as)) {
      covered.push(alias, { identifier: alias });
      if (isQueryValueExpression(value)) {
        covered.push(value);
      }
    }
  }

  return { covered, hasStar };
}
